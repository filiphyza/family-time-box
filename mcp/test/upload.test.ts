import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import UTIF from 'utif2';
import jpeg from 'jpeg-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CachedArchive } from '../src/archive';
import type { StoredCredentials } from '../src/credentials';
import { decodeFirestoreFields, FirestoreSource, IdTokenProvider } from '../src/firestoreSource';
import { createServer } from '../src/server';
import { imageType, prepareUploadFile, prepareUploadPages } from '../src/upload';
import { prepareDocumentPages } from '../src/documentPages';
import { convertedTiffName, orientOnWhite, uploadKind } from '../../utils/imageUploadCore';

const bytes = (...values: number[]) => new Uint8Array(values);
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A 3×2 TIFF: red, green, blue / white, black, half-transparent black. */
const tiff = (metadata: Record<string, unknown> = {}) => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 128]);
  return Buffer.from(UTIF.encodeImage(rgba, 3, 2, metadata as UTIF.IFD));
};

const TITLE = 40091, COMMENT = 40092, KEYWORDS = 40094;
for (const tag of [TITLE, COMMENT, KEYWORDS]) (UTIF as any)._types.basic.rest[tag] = 1;
/** The same with texts as Windows writes them. */
const described = (texts: Record<number, string>) => tiff(Object.fromEntries(Object.entries(texts).map(([tag, text]) => [`t${tag}`, Array.from(Buffer.from(`${text}\0`, 'utf16le'))])));
const LAKE = { [TITLE]: 'Pri jazere', [COMMENT]: 'cca 1990', [KEYWORDS]: 'Miesto: Vzorovo;pôvodný sken: img7;Osoba: Eva Vzorová' };

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'ftb-upload-')); process.env.FTB_MCP_HOME = dir; });
afterAll(async () => { delete process.env.FTB_MCP_HOME; vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

describe('upload preparation (same rules as the app)', () => {
  it('recognises TIFFs by signature, and files that only claim to be TIFFs', () => {
    expect(uploadKind(bytes(0x49, 0x49, 42, 0), 'scan.bin')).toBe('tiff');
    expect(uploadKind(bytes(0x4d, 0x4d, 0, 42), 'scan')).toBe('tiff');
    expect(uploadKind(bytes(0x49, 0x49, 43, 0), 'big.tif')).toBe('unsupportedTiff');
    expect(uploadKind(bytes(0xff, 0xd8, 0xff, 0), 'fake.tif')).toBe('unsupportedTiff');
    expect(uploadKind(bytes(0xff, 0xd8, 0xff, 0), 'photo.jpg')).toBe('image');
    expect(convertedTiffName('img407.TIF')).toBe('img407.jpg');
    expect(convertedTiffName('.tiff')).toBe('scan.jpg');
    expect(imageType(PNG_1x1)).toBe('image/png');
    expect(imageType(Buffer.from('hello world, not an image'))).toBeUndefined();
  });

  it('turns pixels upright for every orientation and composites onto white', () => {
    // 2×1 image: A then B. Orientation 6 (rotate 90° clockwise) gives a 1×2 image A over B.
    const rgba = new Uint8Array([10, 10, 10, 255, 20, 20, 20, 255]);
    const at = (o: number) => { const r = orientOnWhite({ width: 2, height: 1, rgba, orientation: o }); return [r.width, r.height, ...[...r.rgba].filter((_, i) => i % 4 === 0)]; };
    expect(at(1)).toEqual([2, 1, 10, 20]);
    expect(at(2)).toEqual([2, 1, 20, 10]);
    expect(at(3)).toEqual([2, 1, 20, 10]);
    expect(at(6)).toEqual([1, 2, 10, 20]);
    expect(at(8)).toEqual([1, 2, 20, 10]);
    const half = orientOnWhite({ width: 1, height: 1, rgba: new Uint8Array([0, 0, 0, 128]), orientation: 1 });
    expect([...half.rgba]).toEqual([127, 127, 127, 255]);
  });

  it('converts a TIFF to a full-size upright JPEG and keeps other images byte for byte', async () => {
    const tiffPath = path.join(dir, 'img900.tif');
    await writeFile(tiffPath, tiff({ t274: [6] }));
    const converted = await prepareUploadFile(tiffPath);
    expect(converted).toMatchObject({ contentType: 'image/jpeg', fileName: 'img900.jpg', converted: true });
    const decoded = jpeg.decode(converted.bytes);
    expect([decoded.width, decoded.height]).toEqual([2, 3]);

    const pngPath = path.join(dir, 'photo.png');
    await writeFile(pngPath, PNG_1x1);
    const png = await prepareUploadFile(pngPath);
    expect(png).toMatchObject({ contentType: 'image/png', fileName: 'photo.png', converted: false });
    expect(Buffer.compare(png.bytes, PNG_1x1)).toBe(0);

    const textPath = path.join(dir, 'notes.txt');
    await writeFile(textPath, 'not an image');
    await expect(prepareUploadFile(textPath)).rejects.toThrow(/Not an image/);
  });

  it('reads what the file says, with its path as given, but not for the pages of a document', async () => {
    const file = path.join(dir, 'img902.tif');
    await writeFile(file, described(LAKE));
    expect((await prepareUploadFile(file)).details).toEqual({ fileName: 'img902.tif', path: file, title: 'Pri jazere', comment: 'cca 1990', originalScan: 'img7', keywords: ['Miesto: Vzorovo', 'pôvodný sken: img7', 'Osoba: Eva Vzorová'] });
    const [page] = await prepareUploadPages(file);
    expect(page).not.toHaveProperty('details');
    expect(Object.keys((await prepareDocumentPages([file]))[0]).sort()).toEqual(['aspect', 'bytes', 'contentType', 'fileName', 'thumbnail']);
  });
});

describe('upload_photos tool', () => {
  const credentials: StoredCredentials = {
    firebaseConfig: { apiKey: 'key', authDomain: 'd', projectId: 'demo', storageBucket: 'demo.firebasestorage.app', messagingSenderId: '', appId: '' },
    refreshToken: 'r', email: 'someone@example.com', referer: 'http://localhost:4180/', savedAt: '',
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let objects: Map<string, { contentType: string; size: number }>;
  let docs: Map<string, Record<string, unknown>>;
  let client: Client;
  let refused: number | undefined; // how the file details are answered
  let commits: string[][];
  let signedOutAfter: number; // uploads until the sign-in is refused
  const call = async (args: Record<string, unknown>) => {
    const { isError, content } = await client.callTool({ name: 'upload_photos', arguments: args }) as any;
    return { isError, text: content[0].text as string, data: isError ? undefined : JSON.parse(content[0].text) };
  };
  const SIGNED = { changedBy: 'someone@example.com', changedVia: 'claude' };

  beforeEach(async () => {
    objects = new Map();
    refused = undefined;
    commits = [];
    signedOutAfter = Infinity;
    docs = new Map([['photos/old', { id: 'old', fileName: 'photo.png', originalUrl: 'x', uploadDate: 1, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '' }]]);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.host === 'securetoken.googleapis.com') return reply(200, { id_token: 'id', expires_in: '3600' });
      if (url.host === 'firebasestorage.googleapis.com') {
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>).Authorization).toBe('Firebase id');
        if (objects.size >= signedOutAfter) return reply(401, {});
        const name = url.searchParams.get('name')!;
        objects.set(name, { contentType: (init.headers as Record<string, string>)['Content-Type'], size: (init.body as Uint8Array).length });
        return reply(200, { name, downloadTokens: 'tok' });
      }
      const docPath = decodeURIComponent(url.pathname.split('/documents/')[1]);
      if (!init.method) {
        if (docPath === 'photos') return reply(200, { documents: [] });
        if (docPath.startsWith('photoFiles/') && refused) return reply(refused, { error: { status: 'PERMISSION_DENIED' } });
        return reply(404, { error: { status: 'NOT_FOUND' } });
      }
      expect(url.pathname).toMatch(/documents:commit$/);
      const writes = (JSON.parse(String(init.body)).writes as any[]).map(({ update, currentDocument }) => ({ path: update.name.split('/documents/')[1], fields: update.fields, currentDocument }));
      if (writes.some(({ path, currentDocument }) => currentDocument.exists !== false || docs.has(path))) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
      if (refused && writes.some(({ path }) => path.startsWith('photoFiles/'))) return reply(403, { error: { status: 'PERMISSION_DENIED' } });
      commits.push(writes.map(({ path }) => path));
      for (const { path, fields } of writes) docs.set(path, decodeFirestoreFields(fields));
      return reply(200, {});
    }));
    const source = new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined));
    source.loadPhotos = async () => [...docs.values()] as any;
    source.loadFamilyTree = async () => ({ rootId: null, people: [], families: [] });
    const server = createServer(async () => new CachedArchive(source));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
  });

  it('stores the image, then creates the same record the app creates', async () => {
    const tiffPath = path.join(dir, 'img901.tif');
    await writeFile(tiffPath, tiff());
    const pngPath = path.join(dir, 'photo.png');
    await writeFile(pngPath, PNG_1x1);
    const result = await client.callTool({ name: 'upload_photos', arguments: { paths: [tiffPath, pngPath, 'relative.jpg'], automaticSuggestions: true } }) as any;
    const data = JSON.parse(result.content[0].text);
    expect(data).toMatchObject({ uploaded: 2, failed: 1 });
    expect(data.results[2]).toMatchObject({ uploaded: false, error: 'Give an absolute path.' });
    expect(data.results[1]).toMatchObject({ fileName: 'photo.png', sameNameInArchive: true });

    const id = data.results[0].photoId;
    expect(id).toMatch(/^[a-z0-9]{1,9}$/);
    expect(objects.get(`photos/${id}/original`)).toMatchObject({ contentType: 'image/jpeg' });
    expect(docs.get(`photos/${id}`)).toEqual({
      id, fileName: 'img901.jpg', uploadDate: expect.any(Number),
      originalUrl: `https://firebasestorage.googleapis.com/v0/b/demo.firebasestorage.app/o/${encodeURIComponent(`photos/${id}/original`)}?alt=media&token=tok`,
      description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false,
      autoSuggestions: { faces: true, metadata: true }, changedBy: 'someone@example.com', changedVia: 'claude',
    });
    expect(objects.get(`photos/${data.results[1].photoId}/original`)).toEqual({ contentType: 'image/png', size: PNG_1x1.length });
  });

  it('keeps the file details in their own record, saved together with the photo, and suggests what the file says', async () => {
    const file = path.join(dir, 'img903.tif');
    await writeFile(file, described(LAKE));
    const { data } = await call({ paths: [file] }), [result] = data.results, id = result.photoId;
    expect(result).toMatchObject({ date: '1990', dateUnconfirmed: true, suggestedFromFile: { location: 'Vzorovo', description: 'Pri jazere' } });
    expect(result).not.toHaveProperty('fileDetails');
    const said = (value: string) => ({ value, sourcePhotoIds: [], suggestedBy: 'file' });
    expect(docs.get(`photos/${id}`)).toEqual({
      id, fileName: 'img903.jpg', uploadDate: expect.any(Number), originalUrl: expect.any(String), people: [], tags: [], faceTags: [], isRestoring: false,
      dateOfPhoto: '1990', unconfirmed: { date: true }, location: 'Vzorovo', description: 'Pri jazere', aiMetadata: { location: said('Vzorovo'), description: said('Pri jazere') },
      autoSuggestions: { faces: false, metadata: false, file: true }, ...SIGNED, // the name waits for the faces, which the app finds
    });
    expect(docs.get(`photoFiles/${id}`)).toEqual({ ...SIGNED, scans: { [`${id}-legacy-v1`]: { fileName: 'img903.tif', path: file, title: 'Pri jazere', comment: 'cca 1990', originalScan: 'img7', keywords: ['Miesto: Vzorovo', 'pôvodný sken: img7', 'Osoba: Eva Vzorová'] } } });
    expect(commits).toEqual([[`photos/${id}`, `photoFiles/${id}`]]);
  });

  for (const status of [403, 500]) it(`saves the photo without its file details when they cannot be stored (${status}), and says so`, async () => {
    refused = status;
    const file = path.join(dir, 'img904.tif');
    await writeFile(file, described(LAKE));
    const { data } = await call({ paths: [file] }), [result] = data.results;
    expect(result).toMatchObject({ uploaded: true, fileDetails: expect.stringContaining('not saved') });
    expect(docs.get(`photos/${result.photoId}`)).toMatchObject({ dateOfPhoto: '1990', location: 'Vzorovo', autoSuggestions: { faces: false, metadata: false, file: false } });
    expect(docs.has(`photoFiles/${result.photoId}`)).toBe(false);
  });

  it('marks a scan that breaks off and says so', async () => {
    const [whole, broken] = ['whole', 'broken'].map(name => path.join(dir, `${name}.tif`));
    const pixels = Uint8Array.from({ length: 40 * 40 * 4 }, (_, at) => at % 4 === 3 ? 255 : (at >> 2) * 7 % 200);
    await writeFile(whole, Buffer.from(UTIF.encodeImage(pixels, 40, 40)));
    await writeFile(broken, Buffer.from(UTIF.encodeImage(pixels.map((value, at) => at >= 40 * 34 * 4 && at % 4 !== 3 ? 0 : value), 40, 40)));
    const { results } = (await call({ paths: [whole, broken] })).data;
    expect(docs.get(`photos/${results[0].photoId}`)).not.toHaveProperty('needsRescan');
    expect(results[0]).not.toHaveProperty('needsRescan');
    expect(docs.get(`photos/${results[1].photoId}`)).toMatchObject({ needsRescan: true });
    expect(results[1].needsRescan).toContain('breaks off');
    expect((await prepareUploadPages(broken))[0]).not.toHaveProperty('brokenOff');
  });

  it('has a line for every photo when the sign-in is refused in the middle', async () => {
    const file = path.join(dir, 'several.png');
    await writeFile(file, PNG_1x1);
    signedOutAfter = 1;
    const { data } = await call({ paths: [file, file, file] });
    expect(data).toMatchObject({ uploaded: 1, failed: 2, note: expect.stringContaining('Reload') });
    expect(data.results[0]).toMatchObject({ uploaded: true, photoId: expect.any(String) });
    for (const line of data.results.slice(1)) expect(line).toEqual({ file, uploaded: false, error: expect.stringMatching(/^Not uploaded: Firebase Storage refused/) });
    expect(objects.size).toBe(1);
  });

  describe('a better scan', () => {
    let file: string;
    beforeEach(async () => { file = path.join(dir, 'better.png'); await writeFile(file, PNG_1x1); });

    it('is a photo of its own that names the other one', async () => {
      const { data } = await call({ paths: [file], rescanOf: 'old' });
      expect(docs.get(`photos/${data.results[0].photoId}`)).toMatchObject({ rescanOf: 'old', fileName: 'better.png' });
      expect(data).toMatchObject({ rescanOf: 'old', note: expect.stringContaining('Duplicates') });
      expect(data.note).not.toContain('joined');
      expect(docs.get('photos/old')).not.toHaveProperty('rescanOf');
    });

    it('of a photo that was joined into another names the photo that is there now', async () => {
      docs.set('photos/kept', { ...docs.get('photos/old'), id: 'kept', mergedIds: ['gone'] });
      const { data } = await call({ paths: [file], rescanOf: 'gone' });
      expect(docs.get(`photos/${data.results[0].photoId}`)).toMatchObject({ rescanOf: 'kept' });
      expect(data).toMatchObject({ rescanOf: 'kept', joined: ['gone was joined into kept'], note: expect.stringContaining('Duplicates') });
    });

    it('is refused for an unknown photo, more files or a missing one, before anything is stored', async () => {
      const before = new Map(docs);
      expect(await call({ paths: [file], rescanOf: 'nobody' })).toMatchObject({ isError: true, text: expect.stringContaining('No photo with id "nobody"') });
      expect(await call({ paths: [file, file], rescanOf: 'old' })).toMatchObject({ isError: true, text: expect.stringContaining('exactly one path') });
      expect((await call({ paths: [path.join(dir, 'missing.png')], rescanOf: 'old' })).data).toMatchObject({ uploaded: 0, failed: 1 });
      expect([objects.size, docs]).toEqual([0, before]);
    });
  });
});
