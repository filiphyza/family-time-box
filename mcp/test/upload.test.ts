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
import { imageType, prepareUploadFile } from '../src/upload';
import { convertedTiffName, orientOnWhite, uploadKind } from '../../utils/imageUploadCore';

const bytes = (...values: number[]) => new Uint8Array(values);
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A 3×2 TIFF: red, green, blue / white, black, half-transparent black. */
const tiff = (metadata: Record<string, unknown> = {}) => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 128]);
  return Buffer.from(UTIF.encodeImage(rgba, 3, 2, metadata as UTIF.IFD));
};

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

  beforeEach(async () => {
    objects = new Map();
    docs = new Map([['photos/old', { id: 'old', fileName: 'photo.png', originalUrl: 'x', uploadDate: 1, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '' }]]);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.host === 'securetoken.googleapis.com') return reply(200, { id_token: 'id', expires_in: '3600' });
      if (url.host === 'firebasestorage.googleapis.com') {
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>).Authorization).toBe('Firebase id');
        const name = url.searchParams.get('name')!;
        objects.set(name, { contentType: (init.headers as Record<string, string>)['Content-Type'], size: (init.body as Uint8Array).length });
        return reply(200, { name, downloadTokens: 'tok' });
      }
      const docPath = decodeURIComponent(url.pathname.split('/documents/')[1]);
      if (!init.method) {
        if (docPath === 'photos') return reply(200, { documents: [] });
        return reply(404, { error: { status: 'NOT_FOUND' } });
      }
      if (url.searchParams.get('currentDocument.exists') === 'false' && docs.has(docPath)) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
      docs.set(docPath, decodeFirestoreFields(JSON.parse(String(init.body)).fields));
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
});
