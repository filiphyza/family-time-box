import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthError, decodeFirestoreFields, encodeFirestoreFields, FirestoreSource, IdTokenProvider } from '../src/firestoreSource';
import type { StoredCredentials } from '../src/credentials';

const credentials: StoredCredentials = {
  firebaseConfig: { apiKey: 'key', authDomain: 'demo.firebaseapp.com', projectId: 'demo', storageBucket: '', messagingSenderId: '', appId: '' },
  refreshToken: 'refresh-1', email: 'someone@example.com', referer: 'http://localhost:4180/', savedAt: '',
};

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('decodeFirestoreFields', () => {
  it('turns typed Firestore values into plain JSON', () => {
    expect(decodeFirestoreFields({
      s: { stringValue: 'Senica' }, i: { integerValue: '1795737263951' }, d: { doubleValue: 62.7 }, b: { booleanValue: true },
      n: { nullValue: null }, a: { arrayValue: { values: [{ stringValue: 'x' }, { integerValue: '2' }] } }, e: { arrayValue: {} },
      m: { mapValue: { fields: { personId: { stringValue: 'p' } } } },
    })).toEqual({ s: 'Senica', i: 1795737263951, d: 62.7, b: true, n: null, a: ['x', 2], e: [], m: { personId: 'p' } });
  });
});

describe('FirestoreSource', () => {
  it('pages through photos and their index records with a field mask and the user token, using GET only', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      if (url.startsWith('https://securetoken')) return reply(200, { id_token: 'id-1', expires_in: '3600', refresh_token: 'refresh-1' });
      const page2 = url.includes('pageToken=next');
      const face = (count: number) => ({ mapValue: { fields: { faces: { arrayValue: { values: Array.from({ length: count }, () => ({ mapValue: { fields: { embedding: { arrayValue: { values: [{ doubleValue: 0.1 }] } } } } })) } } } } });
      // Photo b is migrated: its index record (two faces) wins over the copy left in its record.
      if (url.includes('/documents/photoIndexes?')) return reply(200, {
        documents: [{ name: 'projects/demo/databases/(default)/documents/photoIndexes/b', fields: { faceRecognition: face(2) } }],
      });
      if (url.includes('/documents/photoNotes?')) return reply(200, { documents: [{ name: 'projects/demo/databases/(default)/documents/photoNotes/b', fields: { notes: { stringValue: 'Album' } } }] });
      if (url.includes('/documents/photoFiles?')) return reply(200, { documents: [{ name: 'projects/demo/databases/(default)/documents/photoFiles/b', fields: encodeFirestoreFields({ scans: { 'b-legacy-v1': { comment: 'Vzorov' } }, changedBy: 'x' }) }] });
      return reply(200, {
        documents: [{ name: `projects/demo/databases/(default)/documents/photos/${page2 ? 'b' : 'a'}`, fields: {
          description: { stringValue: 'x' },
          faceRecognition: { mapValue: { fields: { faces: { arrayValue: { values: [{ mapValue: { fields: { embedding: { arrayValue: { values: [{ doubleValue: 0.1 }] } } } } }] } } } } },
        } }],
        ...(page2 ? {} : { nextPageToken: 'next' }),
      });
    }));
    const photos = await new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)).loadPhotos();
    expect(photos.map(photo => photo.id)).toEqual(['a', 'b']);
    expect(photos[0]).toMatchObject({ detectedFaceCount: 1, people: [], faceTags: [] });
    expect(photos[1]).toMatchObject({ detectedFaceCount: 2, notes: 'Album', fileDetails: { 'b-legacy-v1': { comment: 'Vzorov' } } });
    expect(JSON.stringify(photos)).not.toContain('embedding');

    const firestoreCalls = requests.filter(request => request.url.startsWith('https://firestore'));
    const photoCalls = firestoreCalls.filter(call => call.url.includes('/documents/photos?'));
    const indexCalls = firestoreCalls.filter(call => call.url.includes('/documents/photoIndexes?'));
    expect(photoCalls).toHaveLength(2);
    expect(indexCalls).toHaveLength(1);
    expect(firestoreCalls).toHaveLength(5); // and the notes and file details
    expect(photoCalls[0].url).toContain('/projects/demo/databases/(default)/documents/photos?');
    expect(new URL(photoCalls[0].url).searchParams.getAll('mask.fieldPaths')).toEqual(expect.arrayContaining(['faceTags', 'series', 'notInSeries', 'needsRescan', 'otherScans', 'mergedIds', 'separateFrom', 'rescanOf', 'restoredFrame']));
    for (const call of firestoreCalls) expect(call.url).not.toContain('similarityIndex');
    for (const call of firestoreCalls) {
      expect(call.init?.method ?? 'GET').toBe('GET');
      expect((call.init?.headers as Record<string, string>).Authorization).toBe('Bearer id-1');
    }
    // One token exchange serves all requests, and it sends the login page's origin as Referer.
    const tokenCalls = requests.filter(request => request.url.startsWith('https://securetoken'));
    expect(tokenCalls).toHaveLength(1);
    expect((tokenCalls[0].init?.headers as Record<string, string>).Referer).toBe('http://localhost:4180/');
  });

  it('has the photos without file details when those cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('https://securetoken') ? reply(200, { id_token: 'id', expires_in: '3600' })
      : url.includes('/photoFiles?') ? reply(403, { error: { message: 'Missing or insufficient permissions.' } })
      : url.includes('/photos?') ? reply(200, { documents: [{ name: 'x/photos/a', fields: { description: { stringValue: 'Vzorov' } } }] }) : reply(200, {})));
    const photos = await new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)).loadPhotos();
    expect(photos).toMatchObject([{ id: 'a', description: 'Vzorov' }]);
    expect(photos[0]).not.toHaveProperty('fileDetails');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('returns an empty tree when the document does not exist', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('https://securetoken')
      ? reply(200, { id_token: 'id', expires_in: '3600' }) : reply(404, {})));
    const tree = await new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)).loadFamilyTree();
    expect(tree).toEqual({ rootId: null, people: [], families: [] });
  });

  it('the tree starts from the person who is signed in', async () => {
    const tree = { rootId: { stringValue: 'a' }, families: { arrayValue: {} }, people: { arrayValue: { values: ['a', 'b'].map(id => ({ mapValue: { fields: { id: { stringValue: id }, name: { stringValue: id } } } })) } } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('https://securetoken') ? reply(200, { id_token: 'id', expires_in: '3600' })
      : url.includes('/members/') ? reply(200, { fields: { role: { stringValue: 'owner' }, personId: { stringValue: 'b' } } }) : reply(200, { fields: tree })));
    expect((await new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)).loadFamilyTree()).rootId).toBe('b');
  });

  it('explains a refused account and an expired sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('https://securetoken')
      ? reply(200, { id_token: 'id', expires_in: '3600' }) : reply(403, { error: { message: 'Missing or insufficient permissions.' } })));
    await expect(new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)).loadFamilyTree())
      .rejects.toThrow(/not invited to the archive/);

    vi.stubGlobal('fetch', vi.fn(async () => reply(400, { error: { message: 'TOKEN_EXPIRED' } })));
    const failure = new IdTokenProvider(credentials, async () => undefined).token();
    await expect(failure).rejects.toBeInstanceOf(AuthError);
    await expect(failure).rejects.toThrow(/mcp:login/);
  });

  it('saves a rotated refresh token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { id_token: 'id', expires_in: '3600', refresh_token: 'refresh-2' })));
    const persist = vi.fn(async () => undefined);
    await new IdTokenProvider(credentials, persist).token();
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'refresh-2' }));
  });
});
