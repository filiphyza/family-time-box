import { beforeEach, describe, expect, it } from 'vitest';
import { historyEntries } from '../../utils/history';
import { newImageLinks, removeUnused, unusedFiles } from '../src/images';

const DAY = 24 * 3600_000, NOW = Date.UTC(2026, 11, 28);
const link = (path: string, token: string) => `https://firebasestorage.googleapis.com/v0/b/demo.app/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
const tokenOf = (url: string) => new URL(url).searchParams.get('token')!;

/** Just enough of Cloud Storage and Firestore: files with tokens, versions and an age, and plain records. */
const world = () => {
  const files = new Map<string, { tokens: string; metageneration: number; created: number }>(), records = new Map<string, any>();
  const during: { relink?: () => void } = {};
  const file = (name: string): any => ({ name, get metadata() { const found = files.get(name)!; return { metageneration: found.metageneration, timeCreated: new Date(found.created).toISOString(), metadata: { firebaseStorageDownloadTokens: found.tokens } }; },
    setMetadata: async ({ metadata }: any, { ifMetagenerationMatch }: any = {}) => {
      const found = files.get(name);
      if (!found || ifMetagenerationMatch !== undefined && Number(ifMetagenerationMatch) !== found.metageneration) throw Object.assign(new Error('changed'), { code: 412 });
      found.tokens = metadata.firebaseStorageDownloadTokens; found.metageneration++;
      return [{ metageneration: found.metageneration }];
    },
    delete: async () => { files.delete(name); } });
  const bucket: any = { getFiles: async ({ prefix }: any) => [[...files.keys()].filter(name => name.startsWith(prefix)).map(file)] };
  const ref = (path: string): any => ({ path });
  const db: any = {
    collection: (name: string) => ({ get: async () => ({ docs: [...records.keys()].filter(path => path.startsWith(`${name}/`)).map(path => ({ ref: ref(path), data: () => structuredClone(records.get(path)) })) }) }),
    runTransaction: async (body: any) => { during.relink?.(); during.relink = undefined; return body({ get: async ({ path }: any) => ({ exists: records.has(path), data: () => structuredClone(records.get(path)) }), update: ({ path }: any, fields: any) => records.set(path, { ...records.get(path), ...fields }) }); },
  };
  const add = (path: string, tokens: string, days = 30) => files.set(path, { tokens, metageneration: 1, created: NOW - days * DAY });
  const opens = (url: string) => files.get(decodeURIComponent(new URL(url).pathname.split('/o/')[1]))?.tokens.split(',').includes(tokenOf(url)) ?? false;
  return { files, records, bucket, db, add, opens, during };
};
let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
  w.add('photos/p/original', 'a'); w.add('photos/p/thumbnail', 'b'); w.add('documents/d/1_original_x', 'c');
  w.records.set('photos/p', { id: 'p', description: 'Garden', originalUrl: link('photos/p/original', 'a'), thumbnailUrl: link('photos/p/thumbnail', 'b'), changedBy: 'eva@example.com' });
  w.records.set('documents/d', { id: 'd', name: 'Letter', pages: [{ id: '1', originalUrl: link('documents/d/1_original_x', 'c') }] });
});

describe('new links for every image', () => {
  it('the old ones stop working, the records have the new ones, and nothing else changes', async () => {
    const old = [w.records.get('photos/p').originalUrl, w.records.get('photos/p').thumbnailUrl, w.records.get('documents/d').pages[0].originalUrl];
    await newImageLinks(w.db, w.bucket, 0);
    expect(old.map(w.opens)).toEqual([false, false, false]);
    const photo = w.records.get('photos/p'), page = w.records.get('documents/d').pages[0];
    expect([photo.originalUrl, photo.thumbnailUrl, page.originalUrl].map(w.opens)).toEqual([true, true, true]);
    expect(photo).toMatchObject({ id: 'p', description: 'Garden', changedBy: 'eva@example.com' });
    expect(page.id).toBe('1');
  });

  it('the other scans of a photo get new links, too', async () => {
    w.add('photos/p/original-scan-1', 'd'); w.add('photos/p/original-scan-1-restored', 'e');
    const scan = { id: 's1', fileName: 'a.tif', width: 8, height: 6, originalUrl: link('photos/p/original-scan-1', 'd'), restoredUrl: link('photos/p/original-scan-1-restored', 'e') };
    w.records.get('photos/p').otherScans = [scan];
    await newImageLinks(w.db, w.bucket, 0);
    const [renewed] = w.records.get('photos/p').otherScans;
    expect([scan.originalUrl, scan.restoredUrl].map(w.opens)).toEqual([false, false]);
    expect([renewed.originalUrl, renewed.restoredUrl].map(w.opens)).toEqual([true, true]);
    expect(renewed).toMatchObject({ id: 's1', fileName: 'a.tif', width: 8, height: 6 });
  });

  it('an image replaced meanwhile keeps the link it got', async () => {
    w.during.relink = () => { w.files.set('photos/p/thumbnail', { tokens: 'fresh', metageneration: 1, created: NOW }); w.records.get('photos/p').thumbnailUrl = link('photos/p/thumbnail', 'fresh'); };
    await newImageLinks(w.db, w.bucket, 0);
    expect(tokenOf(w.records.get('photos/p').thumbnailUrl)).toBe('fresh');
    expect(w.opens(w.records.get('photos/p').thumbnailUrl)).toBe(true);
  });

  it('a record that cannot be changed keeps working links, and the run fails so that it is repeated', async () => {
    const { runTransaction } = w.db, url = w.records.get('photos/p').originalUrl;
    w.db.runTransaction = async () => { throw new Error('unavailable'); };
    await expect(newImageLinks(w.db, w.bucket, 0)).rejects.toThrow();
    expect(w.opens(url)).toBe(true);
    w.db.runTransaction = runTransaction;
    await newImageLinks(w.db, w.bucket, 0);
    expect(w.opens(url)).toBe(false);
    expect(w.opens(w.records.get('photos/p').originalUrl)).toBe(true);
  });

  it('is nothing for the history, but another image is', () => {
    const before = { id: 'p', originalUrl: link('photos/p/original', 'a') };
    expect(historyEntries('photos/p', before, { ...before, originalUrl: link('photos/p/original', 'z') })).toEqual([]);
    expect(historyEntries('photos/p', before, { ...before, originalUrl: link('photos/p/other', 'z') })).toHaveLength(1);
    expect(historyEntries('documents/d', { pages: [{ id: '1', originalUrl: link('d', 'a') }] }, { pages: [{ id: '1', originalUrl: link('d', 'z') }] })).toEqual([]);
  });
});

describe('files that nothing uses', () => {
  it('are those that no photo or document names, after a week', async () => {
    w.add('photos/p/restored', 'x', 8); w.add('photos/gone/original', 'x', 30); w.add('photos/new/original', 'x', 6); w.add('other/file', 'x', 30);
    expect((await unusedFiles(w.db, w.bucket, NOW)).map(file => file.name).sort()).toEqual(['photos/gone/original', 'photos/p/restored']);
    expect(await removeUnused(w.db, w.bucket, NOW)).toBe(2);
    expect([...w.files.keys()].sort()).toEqual(['documents/d/1_original_x', 'other/file', 'photos/new/original', 'photos/p/original', 'photos/p/thumbnail']);
  });

  it('the other scans of a photo are used; those that were deleted are not', async () => {
    for (const name of ['original-scan-1', 'original-scan-1-restored', 'original-scan-2']) w.add(`photos/p/${name}`, 'x', 30);
    w.records.get('photos/p').otherScans = [{ id: 's1', fileName: 'a.tif', width: 8, height: 6, originalUrl: link('photos/p/original-scan-1', 'x'), restoredUrl: link('photos/p/original-scan-1-restored', 'x') }];
    expect((await unusedFiles(w.db, w.bucket, NOW)).map(file => file.name)).toEqual(['photos/p/original-scan-2']);
  });

  it('nothing is deleted when it would be suspiciously much, or when there are no records', async () => {
    for (let i = 0; i < 101; i++) w.add(`photos/x${i}/original`, 'x');
    await expect(removeUnused(w.db, w.bucket, NOW)).rejects.toThrow('101');
    w.records.clear();
    await expect(removeUnused(w.db, w.bucket, NOW)).rejects.toThrow('No photos');
    expect(w.files.size).toBe(104);
  });

  it('in a large archive more may go at once: every new restoration leaves the one before it', async () => {
    w.records.set('photos/many', { images: Array.from({ length: 2000 }, (_, i) => { w.add(`photos/many/${i}`, 'x'); return link(`photos/many/${i}`, 'x'); }) });
    for (let i = 0; i < 150; i++) w.add(`photos/many/restored-${i}`, 'x');
    expect(await removeUnused(w.db, w.bucket, NOW)).toBe(150);
  });
});
