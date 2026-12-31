import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Firestore } from 'firebase-admin/firestore';
import type { Role } from '../../utils/roles';
import { CachedArchive, PhotoGone } from '../src/archive';
import { AdminSource } from '../src/remote/adminSource';
import { FamilyOAuthProvider } from '../src/remote/oauth';
import { createServer } from '../src/tools';
import { rawPhotos, tree } from './fixtures';

/** What the hosted connector uses of the Admin SDK, over plain records by path. remote.test.ts uses the real thing. */
const fakeDb = (records: Record<string, any>, touched: string[] = [], refused?: string) => {
  const snapshot = (path: string) => ({ id: path.split('/').at(-1)!, exists: path in records, data: () => structuredClone(records[path]) });
  const touch = (path: string) => { touched.push(path); if (refused && path.startsWith(refused)) throw new Error('7 PERMISSION_DENIED'); };
  const doc = (path: string) => ({ path, get: async () => { touch(path); return snapshot(path); } });
  const list = (name: string, fields?: string[]) => ({ get: async () => { touch(name); return { docs: Object.keys(records).filter(path => path.startsWith(`${name}/`)).map(path => {
    const found = snapshot(path);
    return { ...found, data: () => fields ? Object.fromEntries(Object.entries(found.data()).filter(([key]) => fields.includes(key))) : found.data() };
  }) }; } });
  let count = 0;
  const changeAt = (path: string, segments: string[], value: any) => {
    const parts = [...segments], last = parts.pop()!;
    let target = records[path] ??= {};
    for (const part of parts) target = target[part] ??= {};
    if (value && typeof value === 'object' && value.constructor.name.includes('Delete')) delete target[last]; else target[last] = value;
  };
  const change = (path: string, fields: Record<string, any>) => {
    for (const [field, value] of Object.entries(fields)) changeAt(path, field.split('.'), value);
  };
  return {
    doc, collection: (name: string) => ({ ...list(name), select: (...fields: string[]) => list(name, fields), doc: (id = `auto${++count}`) => doc(`${name}/${id}`) }),
    runTransaction: (body: (tx: any) => unknown) => body({ get: (ref: any) => ref.get(), update: (ref: any, fields: any, ...more: any[]) => {
        if (!more.length) { change(ref.path, fields); return; }
        const pairs = [fields, ...more]; // field path, value, field path, value…
        for (let at = 0; at < pairs.length; at += 2) changeAt(ref.path, pairs[at].segments, pairs[at + 1]);
      },
      set: (ref: any, value: any) => { records[ref.path] = value; }, create: (ref: any, value: any) => { records[ref.path] = value; }, delete: (ref: any) => { delete records[ref.path]; } }),
  } as unknown as Firestore;
};

const archive = () => ({
  ...Object.fromEntries(rawPhotos.map(photo => [`photos/${photo.id}`, { ...structuredClone(photo), notes: `Private ${photo.id}` }])),
  'documents/d1': { id: 'd1', pages: [], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: 'Letter', notes: 'Private letter' },
  'archive/familyTree': structuredClone(tree),
}) as Record<string, any>;
const connect = async (records: Record<string, any>, role: Role, touched?: string[], refused?: string) => {
  const source = new CachedArchive(new AdminSource(fakeDb(records, touched, refused), 'eva@example.com', role));
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([createServer(async () => source, { localFileUploads: false }).connect(far), client.connect(near)]);
  return async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })) as any).content[0].text as string;
};

describe('what a relative gets', () => {
  it('searches and reads, without the internal notes', async () => {
    const call = await connect(archive(), 'relative');
    expect(JSON.parse(await call('archive_overview'))).toMatchObject({ photos: rawPhotos.length });
    expect(await call('get_photo', { photoId: 'p1' })).not.toContain('Private');
    expect(await call('get_document', { documentId: 'd1' })).not.toContain('Private');
    expect(JSON.parse(await call('search_photos', { text: 'Private' })).photos).toEqual([]);
    expect(await (await connect(archive(), 'editor'))('get_photo', { photoId: 'p1' })).toContain('Private p1');
  });

  it('does not get notes that are kept apart, which an editor reads and adds to', async () => {
    const records: Record<string, any> = { ...archive(), 'photoNotes/p1': { notes: 'Secret photo' }, 'documentNotes/d1': { notes: 'Secret letter' } }, call = await connect(records, 'relative');
    expect(await call('get_photo', { photoId: 'p1' }) + await call('get_document', { documentId: 'd1' })).not.toMatch(/Secret|Private/);
    const edit = await connect(records, 'editor'), signed = { changedBy: 'eva@example.com', changedVia: 'claude' };
    expect(await edit('get_photo', { photoId: 'p1' })).toContain('Secret photo');
    expect(await edit('get_document', { documentId: 'd1' })).toContain('Secret letter');
    await edit('add_photo_notes', { photoId: 'p1', text: 'More' });
    await edit('update_document', { documentId: 'd1', notes: 'Read', replace: true });
    expect(records['photoNotes/p1']).toEqual({ notes: expect.stringMatching(/^Secret photo\n\nPoznámka \(Claude, .*\):\nMore$/), ...signed });
    expect(records['documentNotes/d1']).toEqual({ notes: 'Read', ...signed });
    expect([records['photos/p1'], records['documents/d1']].some(record => 'notes' in record)).toBe(false);
  });

  it('sees series and scans but no file details, which are not even read', async () => {
    const records = archive(), touched: string[] = [];
    Object.assign(records['photos/p1'], { series: { id: 's1', name: 'Vzorov' }, otherScans: [{ id: 'two', fileName: 'druhy.jpg', originalUrl: 'https://storage.example/x?token=secret' }], fileDetails: { 'p1-legacy-v1': { comment: 'Carried' } } });
    records['photoFiles/p1'] = { scans: { 'p1-legacy-v1': { comment: 'Hidden' }, two: { back: 'Hidden' } } };
    const get = async (role: Role, seen?: string[]) => (await connect(records, role, seen))('get_photo', { photoId: 'p1' });
    const relative = await get('relative', touched);
    expect(JSON.parse(relative)).toMatchObject({ series: { id: 's1', name: 'Vzorov', cover: false }, otherScans: [{ scanId: 'two', fileName: 'druhy.jpg', needsRescan: false }] });
    expect(relative).not.toMatch(/Hidden|Carried|fileDetails|https:/);
    expect(touched).toContain('photos');
    expect(touched.filter(path => /photoFiles|photoNotes/.test(path))).toEqual([]);
    expect(JSON.parse(await get('editor'))).toMatchObject({ fileDetails: { comment: 'Hidden' }, otherScans: [{ fileDetails: { back: 'Hidden' } }] });
  });

  it('is sent to the app for a correction, and changes nothing', async () => {
    const records = archive(), before = structuredClone(records), call = await connect(records, 'relative');
    for (const [name, args] of [['suggest_photo_details', { photoId: 'p3', date: '1975', reason: 'x' }], ['add_photo_notes', { photoId: 'p3', text: 'x' }],
      ['update_document', { documentId: 'd1', name: 'x' }], ['suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová' }], ['withdraw_suggestion', { photoId: 'p3', field: 'date' }],
      ['create_series', { name: 'Vzorov', photoIds: ['p3'] }], ['update_series', { series: 'Vzorov', name: 'x' }], ['dissolve_series', { series: 'Vzorov' }], ['suggest_photo_details', { photos: [{ photoId: 'p3', date: '1975' }] }],
      ['set_needs_rescan', { photoIds: ['p3'], needsRescan: true }], ['update_file_details', { photoId: 'p3', back: 'x' }], ['edit_photo_note', { photoId: 'p3', paragraph: 'x', remove: true }]] as const)
      expect(await call(name, args)).toContain('“Suggest a correction” in the app');
    expect(await call('list_tree_suggestions')).toContain('“Suggest a correction” in the app');
    expect(records).toEqual(before);
  });
});

describe('file details in the hosted form', () => {
  const signed = { changedBy: 'eva@example.com', changedVia: 'claude' }, scan = '7b.x-1';
  it('are written field by field into their own record, with a backup', async () => {
    const records = archive(), { writer } = new AdminSource(fakeDb(records), 'eva@example.com', 'editor'), photo = structuredClone(records['photos/p1']);
    records['photoFiles/p1'] = { scans: { [scan]: { comment: 'Vzorov', path: 'old.tif' }, other: { back: 'Ján Vzor' } } };
    await writer!.updatePhoto('p1', () => ({ [`fileDetails.${scan}.back`]: 'Eva Vzorová', [`fileDetails.${scan}.path`]: undefined }));
    expect(records['photoFiles/p1']).toEqual({ scans: { [scan]: { comment: 'Vzorov', back: 'Eva Vzorová' }, other: { back: 'Ján Vzor' } }, ...signed });
    expect(records['photos/p1']).toEqual(photo);
    expect(Object.entries(records).filter(([path]) => path.startsWith('mcpBackups/')).map(([, entry]) => entry)).toMatchObject([{ target: 'photos/p1', before: { fileDetails: { [scan]: { path: 'old.tif' } } }, after: { [`fileDetails.${scan}.path`]: null } }]);
    await writer!.updatePhoto('p2', () => ({ notes: 'Album', [`fileDetails.${scan}.back`]: 'x' }));
    expect([records['photoNotes/p2'], records['photoFiles/p2']]).toEqual([{ notes: 'Album', ...signed }, { scans: { [scan]: { back: 'x' } }, ...signed }]);
  });

  it('are stored without what is undefined inside a value, for a new record and an existing one', async () => {
    const records = archive(), { writer } = new AdminSource(fakeDb(records), 'eva@example.com', 'editor');
    for (const make of ['Vymyslená', 'Iná']) {
      await writer!.updatePhoto('p1', () => ({ [`fileDetails.${scan}.camera`]: { make, model: undefined } }));
      expect(records['photoFiles/p1']).toStrictEqual({ scans: { [scan]: { camera: { make } } }, ...signed });
    }
  });

  it('that cannot be read leave the photos readable, but nothing is changed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), records = archive(), before = structuredClone(records), call = await connect(records, 'editor', [], 'photoFiles');
    expect(JSON.parse(await call('get_photo', { photoId: 'p1' }))).toMatchObject({ id: 'p1', notes: 'Private p1', note: expect.stringContaining('File details could not be read just now') });
    expect(await call('search_photos', {})).toContain('File details could not be read just now');
    const relative = await connect(records, 'relative', [], 'photoFiles');
    expect(await relative('get_photo', { photoId: 'p1' }) + await relative('search_photos', {})).not.toMatch(/file details/i);
    expect(await call('suggest_photo_details', { photoId: 'p3', date: '1975' })).toContain('file details of this photo cannot be read');
    expect(records).toEqual(before);
    warn.mockRestore();
  });
});

it('series are saved in the hosted form, and nothing is written when there is nothing to do', async () => {
  const records = archive(), call = await connect(records, 'editor'), made = JSON.parse(await call('create_series', { name: 'Vzorov', photoIds: ['p1', 'p2'], coverPhotoId: 'p2' }));
  expect(records['photos/p2']).toMatchObject({ series: { id: made.series.id, name: 'Vzorov', cover: true }, changedBy: 'eva@example.com', changedVia: 'claude' });
  const before = structuredClone(records);
  expect(JSON.parse(await call('update_series', { series: 'Vzorov', addPhotoIds: ['p1', 'p2'], coverPhotoId: 'p2' })).results).toEqual([{ photoId: 'p1', done: true }, { photoId: 'p2', done: true }]);
  expect(records).toEqual(before); // no backup either
  await expect(new AdminSource(fakeDb(records), 'eva@example.com', 'editor').writer!.updatePhoto('deleted', () => null)).rejects.toBeInstanceOf(PhotoGone);
  expect(JSON.parse(await (await connect(records, 'relative'))('list_series')).series).toMatchObject([{ name: 'Vzorov', photos: 2, coverPhotoId: 'p2' }]);
});

it('relationships are seen from the place of whoever is signed in, whatever the stored starting person', async () => {
  const titles = async (records: Record<string, any>) => {
    const found = JSON.parse(await (await connect(records, 'relative'))('list_people'));
    return { from: found.seenFrom?.id, title: found.people.find((person: any) => person.id === 'filip').relationship };
  };
  const child = tree.families.find(family => family.childIds.includes('filip'))!.parentIds[0];
  const member = { 'members/eva@example.com': { role: 'relative', personId: child } };
  expect((await titles({ ...archive(), ...member })).from).toBe(child);
  expect((await titles({ ...archive(), ...member })).title).toBe('Son');
  expect((await titles({ ...archive(), ...member, 'archive/familyTree': { ...structuredClone(tree), rootId: null } })).title).toBe('Son');
  // Without a card of their own, the stored starting person.
  expect((await titles(archive())).from).toBe('filip');
});

it('every change says who made it, and that it was through Claude', async () => {
  const records = archive(), call = await connect(records, 'editor'), signed = { changedBy: 'eva@example.com', changedVia: 'claude' };
  await call('suggest_photo_details', { photoId: 'p3', date: '1975', reason: 'x' });
  await call('update_document', { documentId: 'd1', name: 'List' });
  await call('suggest_relative', { person: 'Filip Hyža', relation: 'spouse', name: 'Veronika Hyžová' });
  expect(records['photos/p3']).toMatchObject({ dateOfPhoto: '1975', ...signed });
  expect(records['documents/d1']).toMatchObject({ name: 'List', ...signed });
  expect(records['archive/treeSuggestions']).toMatchObject({ suggestions: [expect.anything()], ...signed });
  // The next one reads the signed records.
  expect(JSON.parse(await call('suggest_person_details', { person: 'Filip Hyža', places: ['Nitra'], reason: 'x' }))).toMatchObject({ saved: true });
  const trail = Object.entries(records).filter(([path]) => path.startsWith('mcpBackups/')).map(([, entry]) => entry);
  expect(trail).toHaveLength(4);
  for (const { fields, after } of trail) expect(JSON.stringify([fields, after])).not.toContain('changedBy');
});

it('asks for the role of each address again after a minute', async () => {
  const records: Record<string, any> = { 'members/eva@example.com': { role: 'editor', personId: 'a', addedAt: 1 }, 'members/jan@example.com': { role: 'admin', personId: 'b' } };
  let clock = 1_000_000;
  const provider = new FamilyOAuthProvider({ db: fakeDb(records), auth: {} as any, baseUrl: new URL('https://mcp.example.com/'), now: () => clock });
  expect(await provider.roleOf(' Eva@Example.com ')).toBe('editor');
  for (const nobody of ['jan@example.com', 'x@example.com', 'a/b', '', undefined]) expect(await provider.roleOf(nobody)).toBeNull();
  records['members/eva@example.com'].role = 'relative';
  records['members/x@example.com'] = { role: 'owner', personId: 'c', addedAt: 1 };
  expect([await provider.roleOf('eva@example.com'), await provider.roleOf('x@example.com')]).toEqual(['editor', 'owner']); // only who has access is remembered
  clock += 61_000;
  expect(await provider.roleOf('eva@example.com')).toBe('relative');
  delete records['members/eva@example.com'];
  clock += 61_000;
  expect(await provider.roleOf('eva@example.com')).toBeNull();
});

it('a change of a photo is tried three times when others keep changing it', async () => {
  const db = fakeDb(archive()), run = db.runTransaction.bind(db) as any;
  // As the Admin SDK does: five tries unless told otherwise.
  db.runTransaction = (async (body: any, { maxAttempts = 5 } = {}) => {
    for (let tries = 0; tries < maxAttempts; tries++) await run(body);
    throw new Error('10 ABORTED');
  }) as any;
  let plans = 0;
  await expect(new AdminSource(db, 'eva@example.com', 'editor').writer!.updatePhoto('p1', () => { plans++; return { needsRescan: true }; })).rejects.toThrow('ABORTED');
  expect(plans).toBe(3);
});
