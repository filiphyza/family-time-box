import { beforeEach, describe, expect, it } from 'vitest';
import { copyScan } from '../src/copyScan';

/** Just enough of Cloud Storage and Firestore. */
const world = () => {
  const files = new Map<string, any>(), members: Record<string, any> = { 'owner@example.com': { role: 'owner' }, 'editor@example.com': { role: 'editor' }, 'relative@example.com': { role: 'relative' } };
  const broken = { copy: '' };
  const missing = () => Object.assign(new Error('No such object'), { code: 404 });
  const file = (name: string): any => ({
    name,
    getMetadata: async () => { if (!files.has(name)) throw missing(); return [structuredClone(files.get(name))]; },
    copy: async (target: any, { metadata, ...options }: any) => {
      const from = files.get(name);
      if (!from) throw missing();
      if (files.has(target.name) && options.preconditionOpts?.ifGenerationMatch === 0) throw Object.assign(new Error('exists'), { code: 412 });
      files.set(target.name, { md5Hash: broken.copy && target.name.endsWith(broken.copy) ? 'other' : from.md5Hash, size: from.size, contentType: options.contentType, cacheControl: options.cacheControl, metadata });
    },
    delete: async () => { files.delete(name); },
  });
  const db: any = { doc: (path: string) => ({ get: async () => { const data = members[path.replace('members/', '')]; return { data: () => data }; } }) };
  return { files, broken, db, bucket: { name: 'demo.app', file } as any };
};
let w: ReturnType<typeof world>;
const caller = (email: string, verified = true) => ({ token: { email, email_verified: verified } }) as any;
const copy = (data: unknown, auth: any = caller('owner@example.com')) => copyScan(w.db, w.bucket, auth, data);
const both = { bucket: 'demo.app', photoId: 'a', original: 'photos/b/original', restored: 'photos/b/restored-1' };
beforeEach(() => {
  w = world();
  w.files.set('photos/b/original', { md5Hash: 'one', size: '20', contentType: 'image/jpeg', cacheControl: 'private, max-age=31536000', metadata: { firebaseStorageDownloadTokens: 'old' } });
  w.files.set('photos/b/restored-1', { md5Hash: 'two', size: '30', contentType: 'image/png', metadata: { firebaseStorageDownloadTokens: 'old2' } });
});

describe('copying a scan into another photo', () => {
  it('makes identical files in the folder of the photo, each with a link of its own', async () => {
    const { originalUrl, restoredUrl } = await copy(both);
    for (const [url, source] of [[originalUrl, 'photos/b/original'], [restoredUrl!, 'photos/b/restored-1']]) {
      const { pathname, searchParams, origin } = new URL(url), name = decodeURIComponent(pathname.split('/o/')[1]), made = w.files.get(name), from = w.files.get(source);
      expect(origin + pathname.split('/o/')[0]).toBe('https://firebasestorage.googleapis.com/v0/b/demo.app');
      expect(name).toMatch(/^photos\/a\/original-scan-[0-9a-f-]{36}(-restored)?$/);
      expect([made.md5Hash, made.size, made.contentType, made.cacheControl]).toEqual([from.md5Hash, from.size, from.contentType, from.cacheControl]);
      expect(searchParams.get('token')).toBe(made.metadata.firebaseStorageDownloadTokens);
      expect(made.metadata.firebaseStorageDownloadTokens).not.toBe(from.metadata.firebaseStorageDownloadTokens);
    }
    expect(w.files.size).toBe(4); // what was copied stays
  });

  it('without an enhanced version there is one file', async () => {
    expect(await copy({ ...both, restored: undefined })).toEqual({ originalUrl: expect.any(String) });
    expect(w.files.size).toBe(3);
  });

  it('is for those who may add pictures', async () => {
    await expect(copy(both, caller('editor@example.com'))).resolves.toBeTruthy();
    const before = w.files.size;
    for (const auth of [undefined, caller('relative@example.com'), caller('stranger@example.com'), caller('owner@example.com', false), { token: {} }])
      await expect(copyScan(w.db, w.bucket, auth as any, both)).rejects.toMatchObject({ code: expect.stringMatching(/permission-denied|unauthenticated/) });
    expect(w.files.size).toBe(before);
    await expect(copy(both, caller('Owner@Example.com'))).resolves.toBeTruthy(); // as the rules compare addresses
  });

  it('takes only the pictures of a photo, and writes only into a photo', async () => {
    for (const data of [null, {}, { bucket: 'demo.app', photoId: 'a' }, { ...both, bucket: undefined }, { ...both, photoId: 'a/b' }, { ...both, photoId: '..' }, { ...both, photoId: '' }, { ...both, original: 'documents/d/1_original' }, { ...both, original: 'photos/b/x/original' },
      { ...both, original: 'photos/b/thumbnail' }, { ...both, restored: 'other/file' }, { ...both, original: 7 }])
      await expect(copy(data), JSON.stringify(data)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(w.files.size).toBe(2);
  });

  it('does not call a picture lost that is in another bucket', async () => {
    await expect(copy({ ...both, bucket: 'another.app', original: 'photos/c/original' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('says when a picture is lost, and leaves nothing behind', async () => {
    w.files.delete('photos/b/restored-1');
    await expect(copy(both)).rejects.toMatchObject({ code: 'not-found' });
    expect([...w.files.keys()]).toEqual(['photos/b/original']);
  });

  it('a copy that is not identical is an error, and is removed', async () => {
    w.broken.copy = '-restored';
    await expect(copy(both)).rejects.toMatchObject({ code: 'data-loss' });
    expect(w.files.size).toBe(2);
  });
});
