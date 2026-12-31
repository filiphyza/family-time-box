import { beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CachedArchive, PhotoGone, type ArchivePhoto, type ArchiveSource } from '../src/archive';
import { findSeries, planEditSeries, planPutInSeries } from '../src/series';
import { SAVING_TIME } from '../src/photoSaver';
import { createServer } from '../src/tools';
import { emptyFamilyTree } from '../../utils/familyTree';

const TRIP = { id: 's1', name: 'Výlet do Vzorova' }, WEDDING = { id: 's2', name: 'Svadba' };
const photo = (id: string, uploadDate: number, more: Partial<ArchivePhoto> = {}): ArchivePhoto =>
  ({ id, fileName: `${id}.jpg`, uploadDate, dateOfPhoto: '', description: '', people: [], tags: [], faceTags: [], originalUrl: `https://storage.example/${id}?token=secret`, ...more });

let stored: Map<string, ArchivePhoto>;
let writes: string[];
/** Runs before a photo is read for its change; can change the archive or throw. */
let before: (id: string, attempt: number) => void;
/** Runs after a photo was written; throws when the answer gets lost on the way back. */
let after: (id: string, attempt: number) => void;
/** The transaction runs again although its first run was saved, as the Admin SDK does when it hears nothing. */
let twice: boolean;
let reading: () => void;
/** The time as the connector sees it. */
let clock = 0;
let call: (name: string, args?: Record<string, unknown>) => Promise<any>;

const connect = async (readOnly = false) => {
  let attempt = 0;
  const source: ArchiveSource = {
    description: 'test', loadPhotos: async () => { reading(); return structuredClone([...stored.values()]); }, loadDocuments: async () => [], loadFamilyTree: async () => emptyFamilyTree(),
    loadImage: async () => { throw new Error('no images'); },
    ...(readOnly ? {} : { writer: {
      updatePhoto: async (id, plan) => {
        before(id, ++attempt);
        if (!stored.has(id)) throw new PhotoGone(id);
        const was = structuredClone(stored.get(id)!), patch = plan(was), mine = attempt;
        if (patch) {
          const next: any = { ...was, ...patch };
          for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key];
          stored.set(id, next); writes.push(id);
          after(id, mine);
          if (twice) return { before: structuredClone(next), patch: plan(structuredClone(next)) };
        }
        return { before: was, patch };
      },
      updateDocument: async () => {}, loadTreeSuggestions: async () => { throw new Error('none'); }, updateTreeSuggestions: async () => { throw new Error('none'); },
    } }),
  };
  const archive = new CachedArchive(source), [near, far] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'test', version: '0' });
  await Promise.all([createServer(async () => archive, { localFileUploads: false, now: () => clock }).connect(far), client.connect(near)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const { isError, content } = await client.callTool({ name, arguments: args }) as any;
    return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
  };
};
const seriesOf = (id: string) => stored.get(id)!.series;
const done = (answer: any) => answer.results.filter((line: any) => line.done).map((line: any) => line.photoId);
const listed = async () => (await call('list_series')).series;
const offline = () => { throw new TypeError('fetch failed'); };
/** One failure, and the connection is back. */
const failOnce = (failing: string) => { let failed = false; before = id => { if (id === failing && !failed) { failed = true; offline(); } }; };
/** The call with what its note says to do: the id of the series, and what it tells to add or leave out. */
const asTold = (args: Record<string, any>, note: string) => {
  const next: Record<string, any> = { ...args, series: /series "([^"]+)"/.exec(note)![1], ...(note.includes('move: true') ? { move: true } : {}) };
  const without: string[] = JSON.parse(/without the photos (\[.*?\])/.exec(note)?.[1] ?? '[]');
  for (const list of ['addPhotoIds', 'removePhotoIds']) if (next[list]) next[list] = next[list].filter((id: string) => !without.includes(id));
  if (note.includes('without coverPhotoId')) delete next.coverPhotoId;
  return next;
};

beforeEach(async () => {
  // a, b, c: the trip, c is the newest. w: a wedding. x, y, z: in no series.
  stored = new Map([
    photo('a', 1, { series: TRIP, dateOfPhoto: '1988-07' }), photo('b', 2, { series: { ...TRIP, cover: true }, dateOfPhoto: '1990' }), photo('c', 3, { series: TRIP }),
    photo('w', 4, { series: WEDDING }), photo('x', 5), photo('y', 6, { notInSeries: ['s1', 's9'] }), photo('z', 7),
  ].map(item => [item.id, item]));
  writes = []; before = after = reading = () => {}; twice = false;
  call = await connect();
});

describe('planning a photo', () => {
  it('has only the fields that change, or nothing', () => {
    const y = stored.get('y')!, b = stored.get('b')!;
    expect(planPutInSeries(y, TRIP, false)).toEqual({ series: TRIP, notInSeries: ['s9'] });
    expect(planPutInSeries(b, TRIP, false)).toBeNull(); // still the cover
    expect(planPutInSeries(b, null, false)).toEqual({ series: undefined, notInSeries: ['s1'] });
    expect(planPutInSeries(y, null, false)).toBeNull();
    expect(() => planPutInSeries(b, WEDDING, false)).toThrow('Výlet do Vzorova');
    expect(planPutInSeries(b, WEDDING, true)).toEqual({ series: WEDDING });
    expect(planEditSeries(b, 's1', { name: 'Nový', coverId: 'a' })).toEqual({ series: { id: 's1', name: 'Nový' } });
    expect(planEditSeries(b, 's1', { name: TRIP.name, coverId: 'b' })).toBeNull();
    expect(planEditSeries(b, 's1', null)).toEqual({ series: undefined });
    expect(() => planEditSeries(b, 's2', null)).toThrow('Výlet do Vzorova');
    expect(() => planEditSeries(y, 's1', { name: 'Nový', coverId: '' })).toThrow('not in the series any more');
    expect(planEditSeries(y, 's1', null)).toBeNull();
  });

  it('finds a series by id or by a name only one has', () => {
    const photos = [...stored.values()];
    expect(findSeries(photos, 's1').photos).toHaveLength(3);
    expect(findSeries(photos, ' vylet do vzorova ').id).toBe('s1');
    expect(() => findSeries(photos, 'Vianoce')).toThrow('no series "Vianoce"');
    expect(() => findSeries([...photos, photo('q', 9, { series: { id: 's3', name: 'svadba' } })], 'Svadba')).toThrow(/s3.*s2|s2.*s3/);
  });
});

describe('list_series', () => {
  it('gives name, dates, number of photos and cover, and nothing of the images', async () => {
    stored.get('c')!.dateOfPhoto = '1960'; stored.get('c')!.aiMetadata = { dateOfPhoto: { value: '1960', sourcePhotoIds: [] } } as any; // only suggested
    const answer = await call('list_series');
    expect(answer).toEqual({ total: 2, series: [{ id: 's2', name: 'Svadba', dates: 'unknown', photos: 1, coverPhotoId: 'w' }, { ...TRIP, dates: '1988–1990', photos: 3, coverPhotoId: 'b' }] });
    expect((await call('list_series', { text: 'VZOROVA vylet' })).series.map((item: any) => item.id)).toEqual(['s1']);
  });
});

describe('create_series', () => {
  it('needs one photo only', async () => {
    const answer = await call('create_series', { name: '  Vianoce ', photoIds: ['x'] });
    expect(answer).toMatchObject({ saved: true, series: { name: 'Vianoce', photos: 1 }, results: [{ photoId: 'x', done: true }] });
    expect(seriesOf('x')).toEqual({ id: answer.series.id, name: 'Vianoce' });
    expect((await listed()).map((item: any) => item.name)).toContain('Vianoce'); // the list is fresh
  });

  it('refuses a name that is taken, and names the series', async () => {
    expect((await call('create_series', { name: 'svadba', photoIds: ['x'] })).error).toMatch(/already a series "Svadba" \[id s2, 1 photo\]/);
    expect(writes).toEqual([]);
  });

  it('refuses a photo of another series in its own line, and moves it with move', async () => {
    const answer = await call('create_series', { name: 'Vianoce', photoIds: ['x', 'w'], coverPhotoId: 'w' });
    expect(answer.results).toEqual([{ photoId: 'x', done: true }, { photoId: 'w', done: false, reason: expect.stringContaining('"Svadba"') }]);
    expect(seriesOf('w')).toEqual(WEDDING);
    expect(answer.note).toContain(`only when the user wants to take them out of it, call update_series with series "${answer.series.id}" and addPhotoIds ["w"] and coverPhotoId "w" and move: true`);
    const moved = await call('update_series', { series: answer.series.id, addPhotoIds: ['w'], coverPhotoId: 'w', move: true });
    expect(seriesOf('w')).toEqual({ id: answer.series.id, name: 'Vianoce', cover: true });
    expect(moved.note).toContain('"Svadba" has no photos left');
  });

  it('interrupted, keeps move: true in what it says to do', async () => {
    failOnce('w');
    const args = { name: 'Vianoce', photoIds: ['x', 'w'], move: true }, first = await call('create_series', args), told = `call update_series with series "${first.series.id}" and addPhotoIds ["w"] and move: true`;
    expect(first.note).toContain(told);
    expect((await call('create_series', args)).error).toContain(told);
    expect((await call('create_series', { ...args, move: undefined })).error).toMatch(/only when the user wants .*move: true/);
    expect(await call('update_series', { series: first.series.id, addPhotoIds: ['w'], move: true })).toMatchObject({ results: [{ done: true }], series: { photos: 2 } });
  });

  it('passes over photos that are deleted meanwhile, and does not tell to add them', async () => {
    before = id => { if (id === 'a') for (const gone of ['x', 'y', 'z']) stored.delete(gone); if (id === 'b') offline(); };
    const answer = await call('create_series', { name: 'Vianoce', photoIds: ['a', 'x', 'y', 'z', 'c', 'b'], move: true });
    expect(done(answer)).toEqual(['a', 'c']);
    expect(answer.results[1].reason).toContain('not in the archive any more');
    expect(answer.note).toContain('addPhotoIds ["b"]');
  });

  it('leaves out a deleted cover also as coverPhotoId', async () => {
    before = id => { stored.delete('x'); if (id === 'y') offline(); };
    const { note } = await call('create_series', { name: 'Vianoce', photoIds: ['x', 'y'], coverPhotoId: 'x' });
    expect(note).toMatch(/Send the same call again, without the photos \["x"\].* and without coverPhotoId/);
  });

  it('makes no series when no photo can be in it', async () => {
    expect(await call('create_series', { name: 'Vianoce', photoIds: ['w'] })).toMatchObject({ saved: false, series: null, results: [{ done: false }] });
  });

  it('refuses what is unknown or makes no sense before anything is saved', async () => {
    expect((await call('create_series', { name: 'Vianoce', photoIds: ['x', 'nope'] })).error).toContain('"nope"');
    expect((await call('create_series', { name: '  ', photoIds: ['x'] })).error).toContain('empty');
    expect((await call('create_series', { name: 'Vianoce', photoIds: ['x'], coverPhotoId: 'y' })).error).toContain('coverPhotoId');
    for (const photoIds of [[], Array.from({ length: 51 }, (_, at) => `n${at}`)]) expect((await call('create_series', { name: 'Vianoce', photoIds })).error).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it('interrupted, says what is done and how to go on, and never makes a second series', async () => {
    const photoIds = Array.from({ length: 50 }, (_, at) => `n${at}`);
    photoIds.forEach((id, at) => stored.set(id, photo(id, 100 + at)));
    before = (_id, attempt) => { if (attempt > 20) offline(); };
    const args = { name: 'Vianoce', photoIds, coverPhotoId: 'n49' }, first = await call('create_series', args), { id } = first.series;
    expect(first.results).toHaveLength(50);
    expect(done(first)).toEqual(photoIds.slice(0, 20));
    expect(first.results[20].reason).toContain('fetch failed');
    expect(first.results[49].reason).toContain('Not tried');
    expect(first.note).toContain(`"${id}"`);
    before = () => {};
    const again = (await call('create_series', args)).error;
    expect(again).toContain(id);
    expect(again).toContain('20 of these 50 photos are in it already');
    expect(writes).toHaveLength(20);
    // What both answers say to do.
    const addPhotoIds = JSON.parse(/addPhotoIds (\[.*?\])/.exec(again)![1]);
    expect(first.note).toContain(JSON.stringify(addPhotoIds));
    expect(await call('update_series', { series: id, addPhotoIds, coverPhotoId: 'n49' })).toMatchObject({ saved: true, series: { id, photos: 50 } });
    expect((await listed()).filter((item: any) => item.name === 'Vianoce')).toMatchObject([{ id, photos: 50, coverPhotoId: 'n49' }]);
    expect((await call('create_series', args)).error).toContain('nothing left to do');
  });
});

describe('update_series', () => {
  it('adds photos, which no longer decline it, and takes photos out, which then do', async () => {
    const answer = await call('update_series', { series: 'Výlet do Vzorova', addPhotoIds: ['y'], removePhotoIds: ['a'] });
    expect(answer).toMatchObject({ saved: true, series: { ...TRIP, photos: 3 } });
    expect(stored.get('y')).toMatchObject({ series: TRIP, notInSeries: ['s9'] });
    expect(stored.get('a')!.notInSeries).toEqual(['s1']);
    expect(seriesOf('a')).toBeUndefined();
    expect(writes).toEqual(['y', 'a']);
  });

  it('without its cover the next photo stands for it, as in the app', async () => {
    await call('update_series', { series: 's1', removePhotoIds: ['b'] });
    expect((await listed())[1]).toMatchObject({ id: 's1', photos: 2, coverPhotoId: 'c' });
  });

  it('says when the last photo is out and the series gone', async () => {
    const answer = await call('update_series', { series: 's2', removePhotoIds: ['w'] });
    expect(answer).toMatchObject({ saved: true, series: { ...WEDDING, photos: 0 }, note: expect.stringContaining('"Svadba" has no photos left, so it is gone') });
    expect(await listed()).toHaveLength(1);
  });

  it('renames every photo of a long series and sets the cover', async () => {
    for (let at = 0; at < 70; at++) stored.set(`n${at}`, photo(`n${at}`, 100 + at, { series: TRIP }));
    const answer = await call('update_series', { series: 's1', name: ' Leto ', coverPhotoId: 'a' });
    expect(done(answer)).toHaveLength(73);
    const members = [...stored.values()].filter(({ series }) => series?.id === 's1');
    expect(new Set(members.map(({ series }) => series!.name))).toEqual(new Set(['Leto']));
    expect(members.filter(({ series }) => series!.cover).map(({ id }) => id)).toEqual(['a']);
  });

  it('a rename keeps the cover', async () => {
    await call('update_series', { series: 's1', name: 'Leto' });
    expect((await listed())[0]).toMatchObject({ id: 's1', name: 'Leto', coverPhotoId: 'b' });
  });

  it.each([1, 2, 3, 4, 5])('interrupted after %i photos, the same call by the old name finishes it', async count => {
    const args = { series: 'Výlet do Vzorova', name: 'Leto', addPhotoIds: ['x', 'z'], removePhotoIds: ['a'], coverPhotoId: 'z' };
    before = (_id, attempt) => { if (attempt > count - 1) offline(); };
    const first = await call('update_series', args);
    expect(first.results.map((line: any) => line.photoId).sort()).toEqual(expect.arrayContaining(['a', 'x', 'z']));
    before = () => {};
    expect(first.note).toContain('series "s1"');
    expect((await call('update_series', args)).results.every((line: any) => line.done)).toBe(true);
    expect(await listed()).toMatchObject([{ id: 's1', name: 'Leto', photos: 4, coverPhotoId: 'z' }, { id: 's2' }]);
    expect([...stored.values()].filter(({ series }) => series?.cover).map(({ id }) => id)).toEqual(['z']);
    // The answer was lost and the call comes once more.
    expect((await call('update_series', args)).error).toMatch(/no series "Výlet do Vzorova", but there is "Leto" \[id s1/);
  });

  it('a rename with one failed add is finished as the note says', async () => {
    failOnce('x');
    const args = { series: 'Výlet do Vzorova', name: 'Leto', addPhotoIds: ['x'] }, first = await call('update_series', args);
    expect(first.results.find((line: any) => line.photoId === 'x').done).toBe(false);
    expect((await call('update_series', asTold(args, first.note))).results.every((line: any) => line.done)).toBe(true);
    expect(seriesOf('x')).toEqual({ id: 's1', name: 'Leto' });
  });

  it('a rename with an add that is in another series says how to move it', async () => {
    const args = { series: 'Výlet do Vzorova', name: 'Leto', addPhotoIds: ['w'] }, first = await call('update_series', args);
    expect(first.note).toContain('only when the user wants');
    await call('update_series', asTold(args, first.note));
    expect(seriesOf('w')).toEqual({ id: 's1', name: 'Leto' });
  });

  it.each([['the connection', 'x'], ['another series', 'a']])('does not empty a series when the photo to be added fails because of %s', async (_cause, id) => {
    failOnce('x');
    const args = { series: 'Svadba', name: 'Sobáš', addPhotoIds: [id], removePhotoIds: ['w'] }, first = await call('update_series', args);
    expect(first).toMatchObject({ saved: false, series: { ...WEDDING, photos: 1 }, results: [{ photoId: id, done: false }, { photoId: 'w', done: false, reason: expect.stringContaining('left empty') }] });
    expect(seriesOf('w')).toEqual(WEDDING);
    expect((await call('update_series', asTold(args, first.note))).results.every((line: any) => line.done)).toBe(true);
    expect([seriesOf('w'), seriesOf(id)]).toEqual([undefined, { id: 's2', name: 'Sobáš', cover: true }]); // a rename fixes the shown cover, as in the app
  });

  it('a photo taken out meanwhile is not done, and as a new cover leaves the old one', async () => {
    before = id => { if (id === 'a') delete stored.get('a')!.series; };
    const args = { series: 's1', name: 'Leto', coverPhotoId: 'a' }, answer = await call('update_series', args);
    expect(answer.results.find((line: any) => line.photoId === 'a')).toMatchObject({ done: false, reason: expect.stringContaining('not in the series any more') });
    expect(seriesOf('b')).toEqual({ id: 's1', name: 'Leto', cover: true });
  });

  it.each([['taken out', () => { delete stored.get('x')!.series; }], ['deleted', () => { stored.delete('x'); }]])('the old cover stays when the new one is added and then %s', async (_what, change) => {
    let seen = 0;
    before = id => { if (id === 'x' && ++seen === 2) change(); };
    const answer = await call('update_series', { series: 's1', name: 'Leto', addPhotoIds: ['x'], coverPhotoId: 'x' });
    expect(answer.results.find((line: any) => line.photoId === 'x').done).toBe(false);
    expect(seriesOf('b')).toEqual({ id: 's1', name: 'Leto', cover: true });
    expect(answer.note).not.toContain('move: true');
  });

  it('leaves out what a repeated call would be refused for', async () => {
    let failed = false;
    before = id => { if (id === 'a') delete stored.get('a')!.series; if (id === 'y') stored.delete('y'); if (id === 'x' && !failed) { failed = true; offline(); } };
    const args = { series: 's1', name: 'Leto', coverPhotoId: 'a', addPhotoIds: ['x', 'y'] }, first = await call('update_series', args);
    const second = await call('update_series', asTold(args, first.note));
    expect(second.error).toBeUndefined();
    expect(seriesOf('x')).toEqual({ id: 's1', name: 'Leto' });
  });

  it('says that nothing was written when all is as asked', async () => {
    const answer = await call('update_series', { series: 's1', name: TRIP.name, coverPhotoId: 'b', removePhotoIds: ['x'] });
    expect(answer).toMatchObject({ saved: false, note: expect.stringContaining('already as asked') });
    expect(answer.note).not.toContain('Reload');
    expect(answer.results.every((line: any) => line.done)).toBe(true);
    expect(writes).toEqual([]);
  });

  it('one photo that cannot be saved does not stop the others', async () => {
    before = id => { if (id === 'x') offline(); };
    expect((await call('update_series', { series: 's1', addPhotoIds: ['x', 'y', 'z'] })).results.map((line: any) => line.done)).toEqual([false, true, true]);
  });

  it('a new cover that cannot be saved leaves the old one', async () => {
    before = id => { if (id === 'a') offline(); };
    expect(await call('update_series', { series: 's1', coverPhotoId: 'a' })).toMatchObject({ saved: false, results: [{ photoId: 'a', done: false }, { photoId: 'b', done: false, reason: expect.stringContaining('new cover') }] });
    expect(seriesOf('b')!.cover).toBe(true);
  });

  it('leaves a photo that somebody moved meanwhile where it is', async () => {
    before = id => { if (['a', 'c', 'x'].includes(id)) stored.get(id)!.series = { id: 's7', name: 'Iná' }; };
    const answer = await call('update_series', { series: 's1', name: 'Leto', addPhotoIds: ['x'], removePhotoIds: ['a'], move: true });
    for (const id of ['a', 'c', 'x']) {
      expect(answer.results.find((line: any) => line.photoId === id)).toMatchObject({ done: false, reason: expect.stringContaining('"Iná"') });
      expect(seriesOf(id)).toEqual({ id: 's7', name: 'Iná' });
      expect(stored.get(id)).not.toHaveProperty('notInSeries');
    }
    expect(seriesOf('b')!.name).toBe('Leto');
  });

  it('refuses before anything is saved', async () => {
    const refused = async (args: Record<string, unknown>) => (await call('update_series', { series: 's1', ...args })).error;
    expect(await refused({})).toContain('at least one of');
    expect(await refused({ addPhotoIds: ['x', 'nope'] })).toContain('"nope"');
    expect(await refused({ coverPhotoId: 'x' })).toContain('cover has to be a photo of the series');
    expect(await refused({ coverPhotoId: 'b', removePhotoIds: ['b'] })).toContain('cover has to be');
    expect(await refused({ addPhotoIds: ['x'], removePhotoIds: ['x'] })).toContain('at once');
    expect(await refused({ name: 'SVADBA' })).toContain('[id s2');
    expect(await refused({ series: 'Vianoce', name: 'Leto' })).toContain('no series "Vianoce"');
    const many = (prefix: string) => Array.from({ length: 30 }, (_, at) => `${prefix}${at}`);
    expect(await refused({ addPhotoIds: many('m'), removePhotoIds: many('n') })).toContain('at most 50');
    stored.set('q', photo('q', 9, { series: { id: 's3', name: 'Svadba' } }));
    expect((await call('update_series', { series: 'Svadba', name: 'Leto' })).error).toMatch(/s2.*Use the id|s3.*Use the id/);
    expect(writes).toEqual([]);
  });
});

type Call = [name: string, args: Record<string, any>];
const cases: [string, Call][] = [
  ['create with one photo', ['create_series', { name: 'Vianoce', photoIds: ['x'] }]],
  ['create with a cover and a move', ['create_series', { name: 'Vianoce', photoIds: ['x', 'w', 'y'], coverPhotoId: 'y', move: true }]],
  ['add', ['update_series', { series: 's1', addPhotoIds: ['x', 'y'] }]],
  ['remove', ['update_series', { series: 's1', removePhotoIds: ['a', 'b'] }]],
  ['remove the only photo', ['update_series', { series: 's2', removePhotoIds: ['w'] }]],
  ['only the cover', ['update_series', { series: 's1', coverPhotoId: 'a' }]],
  ['add as the cover', ['update_series', { series: 's1', addPhotoIds: ['x'], coverPhotoId: 'x' }]],
  ['rename', ['update_series', { series: TRIP.name, name: 'Leto' }]],
  ['rename, add, remove and cover', ['update_series', { series: TRIP.name, name: 'Leto', addPhotoIds: ['x'], removePhotoIds: ['a'], coverPhotoId: 'x' }]],
  ['replace all', ['update_series', { series: 's2', name: 'Sobáš', addPhotoIds: ['x'], removePhotoIds: ['w'] }]],
  ['dissolve one', ['dissolve_series', { series: 's2' }]],
  ['dissolve three', ['dissolve_series', { series: TRIP.name }]],
];
const state = () => [...stored.values()].map(({ id, series, notInSeries }) => [id, series?.name, Boolean(series?.cover), notInSeries]);
/** What the note says to do, word for word; undefined when it says there is nothing more to do. */
const nextCall = async ([name, args]: Call, { note = '' }: any): Promise<Call | undefined> => {
  const same = /[Ss]end the same call again/.test(note), update = note.includes('call update_series'), dissolve = note.includes('call dissolve_series again');
  if (!same && !update && !dissolve) return undefined;
  const id = /series "([^"]+)"/.exec(note)?.[1];
  if (note.includes('list_series')) {
    const there = (await listed()).some((item: any) => item.id === id);
    if (!there) return name === 'create_series' ? [name, args] : undefined;
  }
  if (update) return ['update_series', { series: id, addPhotoIds: JSON.parse(/addPhotoIds (\[.*?\])/.exec(note)?.[1] ?? '[]'), coverPhotoId: /coverPhotoId "([^"]+)"/.exec(note)?.[1], move: note.includes('move: true') || undefined }];
  return [name, name === 'create_series' ? args : asTold(args, note)];
};

describe('when the answer about a save is lost', () => {
  const follow = async (wanted: Call, answer: any) => { const next = await nextCall(wanted, answer); return next && call(...next); };
  const reset = async () => { const fresh = new Map(start); stored = structuredClone(fresh); writes = []; before = after = reading = () => {}; twice = false; call = await connect(); };
  let start: typeof stored;
  beforeEach(() => { start = structuredClone(stored); });
  const kinds: [string, (at: number) => void][] = [
    ['one answer', at => { after = (_id, attempt) => { if (attempt === at) offline(); }; }],
    ['one answer, and the archive cannot be read again', at => { let lost = false; after = (_id, attempt) => { if (attempt === at) { lost = true; offline(); } }; reading = () => { if (lost) offline(); }; }],
    ['one answer, and then the connection', at => {
      let lost = false;
      after = (_id, attempt) => { if (attempt === at) { lost = true; offline(); } };
      before = () => { if (lost) offline(); }; reading = () => { if (lost) offline(); };
    }],
    ['one answer, and then the connection for saving only', at => { after = (_id, attempt) => { if (attempt === at) offline(); }; before = (_id, attempt) => { if (attempt > at) offline(); }; }],
    ['one answer, and the archive cannot be read at first', at => { let left = 0; after = (_id, attempt) => { if (attempt === at) { left = 1; offline(); } }; reading = () => { if (left-- > 0) offline(); }; }],
    ['the connection before a save, once', at => { before = (_id, attempt) => { if (attempt === at) offline(); }; }],
    ['no answer, but the plan runs twice', () => { twice = true; }],
    ['no connection, but time', at => { after = (_id, attempt) => { if (attempt === at) clock += SAVING_TIME; }; }],
    ['one answer, and time', at => { after = (_id, attempt) => { if (attempt === at) { clock += SAVING_TIME; offline(); } }; }],
    ['one answer, and time while the archive is read again', at => { let lost = false; after = (_id, attempt) => { if (attempt === at) { lost = true; offline(); } }; reading = () => { if (lost) clock += SAVING_TIME; }; }],
    ['one answer, and time, and the archive cannot be read again', at => { let lost = false; after = (_id, attempt) => { if (attempt === at) { lost = true; clock += SAVING_TIME; offline(); } }; reading = () => { if (lost) offline(); }; }],
  ];
  describe.each(kinds)('lost: %s', (_kind, disturb) => {
    it.each(cases)('%s', async (_case, wanted) => {
      await call(...wanted);
      const goal = state(), most = writes.length;
      expect(most).toBeGreaterThan(0);
      for (let at = 1; at <= most; at++) {
        await reset();
        disturb(at);
        const answer = await call(...wanted), wrote = writes.length > 0;
        expect(answer.error).toBeUndefined();
        if (wrote) expect(answer.saved).not.toBe(false); else expect(answer.saved).toBe(false);
        if (answer.saved === 'unknown') expect(answer.note).toMatch(/not known.*list_series/);
        if (answer.saved !== true) expect(answer.note).not.toContain('already as asked');
        for (const line of answer.results) if (line.done) expect(line.reason).toBeUndefined();
        before = after = reading = () => {}; twice = false;
        const next = await follow(wanted, answer);
        expect(next?.error).toBeUndefined();
        expect(state()).toEqual(goal);
      }
    });
    it('is not called unknown when the archive could be read', async () => {
      disturb(1);
      let failed = false; const was = reading; reading = () => { try { was(); } catch (error) { failed = true; throw error; } };
      const answer = await call('create_series', { name: 'Vianoce', photoIds: ['x'] });
      expect(answer.saved).toBe(failed && writes.length ? 'unknown' : writes.length > 0);
    });
  });
});

describe('when the time of a call is over', () => {
  const slow: [string, () => void][] = [
    ['reading the archive', () => { reading = () => { clock += SAVING_TIME + 5_000; }; }],
    ['every save', () => { after = () => { clock += SAVING_TIME; }; }],
    ['every look at a photo', () => { before = () => { clock += SAVING_TIME / 2; }; }],
    ['reading, and the first answer is lost', () => { reading = () => { clock += SAVING_TIME; answered = false; }; after = () => { if (!answered) { answered = true; offline(); } }; }],
  ];
  let answered = false;
  const more: [string, Call][] = [...cases,
    ['add many', ['update_series', { series: 's1', addPhotoIds: ['x', 'n0', 'n1', 'n2', 'n3', 'y'], removePhotoIds: ['a', 'c'], coverPhotoId: 'n2', name: 'Leto' }]],
    ['rename many', ['update_series', { series: 's5', name: 'Zima' }]],
  ];
  beforeEach(() => {
    for (let at = 0; at < 4; at++) { stored.set(`n${at}`, photo(`n${at}`, 20 + at)); stored.set(`m${at}`, photo(`m${at}`, 30 + at, { series: { id: 's5', name: 'Jeseň', ...(at === 2 ? { cover: true } : {}) } })); }
  });
  describe.each(slow)('slow: %s', (_kind, disturb) => {
    it.each(more)('%s: every call goes on, and what is told finishes it', async (_case, wanted) => {
      const start = structuredClone(stored);
      await call(...wanted);
      const goal = state(), most = writes.length;
      stored = start; writes = [];
      let next: Call | undefined = wanted, calls = 0;
      while (next) {
        expect(++calls).toBeLessThanOrEqual(most + 1);
        disturb();
        const wrote = writes.length, answer: any = await call(...next);
        before = after = reading = () => {};
        expect(answer.error).toBeUndefined();
        for (const line of answer.results) if (!line.done) expect(line.reason).toMatch(/^Not tried, because/);
        next = await nextCall(next, answer);
        if (next) expect(writes.length).toBeGreaterThan(wrote);
      }
      expect(state()).toEqual(goal);
      expect(calls).toBeGreaterThan(most > 2 ? 1 : 0);
    });
  });

  it('starts no save any more after 80 seconds, but always makes one', async () => {
    expect(SAVING_TIME).toBe(80_000);
    before = () => { clock += 30_000; };
    const photoIds = ['a', 'b', 'c', 'x', 'y', 'z'], mark = () => call('set_needs_rescan', { photoIds, needsRescan: true });
    const first = await mark();
    expect(done(first)).toEqual(['a', 'b', 'c']);
    expect(first).toMatchObject({ saved: true, note: expect.stringContaining('send the same call again') });
    expect(first.results[3]).toEqual({ photoId: 'x', done: false, reason: 'Not tried, because the time for this call was over.' });
    reading = () => { clock += 100_000; };
    for (const [count, photoId] of [[4, 'x'], [5, 'y'], [6, 'z']] as const) {
      const next = await mark();
      expect([done(next).length, writes.at(-1), next.saved]).toEqual([count, photoId, true]);
    }
    expect(await mark()).toMatchObject({ saved: false, note: expect.stringContaining('already as asked') });
    expect(writes).toEqual(photoIds);
  });

  it('is not held up by photos that are refused, and leaves them to the user', async () => {
    reading = () => { clock += 100_000; };
    const { results } = await call('update_series', { series: 's1', addPhotoIds: ['w', 'x', 'y'] });
    expect(results).toEqual([{ photoId: 'w', done: false, reason: expect.stringContaining('"Svadba"') }, { photoId: 'x', done: true }, { photoId: 'y', done: false, reason: expect.stringContaining('Not tried') }]);
  });
});

describe('a photo that was joined into another', () => {
  const joinInto = (kept: string, ...old: string[]) => { stored.get(kept)!.mergedIds = old; };

  it('is that one for every tool of series, counts once, and is named', async () => {
    joinInto('x', 'x1', 'x2'); joinInto('a', 'a1'); joinInto('w', 'w1');
    const made = await call('create_series', { name: 'Vianoce', photoIds: ['x1', 'x', 'y'], coverPhotoId: 'x2' });
    expect(made).toMatchObject({ series: { photos: 2 }, joined: ['x1 was joined into x', 'x2 was joined into x'], results: [{ photoId: 'x', done: true }, { photoId: 'y', done: true }] });
    expect(seriesOf('x')!.cover).toBe(true);
    const changed = await call('update_series', { series: 's1', addPhotoIds: ['w1'], removePhotoIds: ['a1', 'a'], coverPhotoId: 'w1', move: true });
    expect(changed).toMatchObject({ joined: ['w1 was joined into w', 'a1 was joined into a'], results: expect.arrayContaining([{ photoId: 'w', done: true }, { photoId: 'a', done: true }]) });
    expect([seriesOf('w'), seriesOf('a')]).toEqual([{ ...TRIP, cover: true }, undefined]);
    expect((await call('update_series', { series: 's1', addPhotoIds: ['x1'], removePhotoIds: ['x'] })).error).toMatch(/at once: x\..*x1 was joined into x/);
    expect((await call('update_series', { series: 's1', addPhotoIds: ['x1', 'nope'] })).error).toMatch(/No photo with id "nope"\./);
  });

  it('while the call runs has its own line, and the same call again goes to the other photo', async () => {
    before = id => { if (id === 'x' && stored.delete('x')) joinInto('z', 'x'); };
    const args = { photoIds: ['y', 'x'], needsRescan: true }, first = await call('set_needs_rescan', args);
    expect(first.results).toEqual([{ photoId: 'y', done: true }, { photoId: 'x', done: false, reason: 'It is not in the archive any more.' }]);
    expect(await call('set_needs_rescan', args)).toMatchObject({ results: [{ photoId: 'y', done: true }, { photoId: 'z', done: true }], joined: ['x was joined into z'] });
  });
});

describe('dissolve_series', () => {
  it('keeps the photos, and after an interruption the same call finishes it', async () => {
    before = (_id, attempt) => { if (attempt > 1) offline(); };
    const first = await call('dissolve_series', { series: 'Výlet do Vzorova' });
    expect(done(first)).toHaveLength(1);
    expect(first.series.photos).toBe(2);
    before = () => {};
    expect(first.note).toContain('series "s1"');
    expect(await call('dissolve_series', { series: 's1' })).toMatchObject({ saved: true, series: { photos: 0 } });
    expect(stored.size).toBe(7);
    expect(await listed()).toMatchObject([{ id: 's2' }]);
    expect(stored.get('a')).not.toHaveProperty('notInSeries'); // as in the app
  });
});

it('a source that cannot be written refuses, but lists', async () => {
  call = await connect(true);
  for (const [name, args] of [['create_series', { name: 'Vianoce', photoIds: ['x'] }], ['update_series', { series: 's1', name: 'Leto' }], ['dissolve_series', { series: 's1' }]] as const) expect((await call(name, args)).error).toContain('only be saved to the hosted archive');
  expect(await listed()).toHaveLength(2);
});
