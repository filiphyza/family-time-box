import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import UTIF from 'utif2';
import jpeg from 'jpeg-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ArchiveDocument } from '../../types';
import { CachedArchive, type ArchiveSource } from '../src/archive';
import type { StoredCredentials } from '../src/credentials';
import { imageSize, prepareDocumentPages, readableCopy } from '../src/documentPages';
import { planDocumentUpdate, searchDocuments, toArchiveDocument } from '../src/documents';
import { decodeFirestoreFields, encodeFirestoreFields, FirestoreSource, IdTokenProvider } from '../src/firestoreSource';
import { FolderSource } from '../src/folderSource';
import { createServer } from '../src/server';
import { tree } from './fixtures';

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const page = (id: string, extra = {}) => ({ id, fileName: `${id}.jpg`, originalUrl: `images/${id}.jpg`, thumbnailUrl: `images/${id}.jpg`, aspect: 0.7, ...extra });
const letter = { id: 'd1', name: 'List z frontu', uploadDate: 1, date: '1944-11', location: 'Dukla', description: 'Pavol píše domov', notes: 'z povaly', senders: [{ name: 'Pavol Hyža', personId: 'palo' }], recipients: [{ name: 'Teta Mária', unconfirmed: true }], pages: [page('a'), page('b')], unconfirmed: { date: true } };
const old = { id: 'd2', uploadDate: 2, date: '', location: '', description: '', notes: '', senders: [], recipients: [], pages: [page('c')] }; // Saved before names existed.
const documents = [letter, old].map(document => toArchiveDocument(structuredClone(document)));

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ftb-documents-'));
  process.env.FTB_MCP_HOME = path.join(dir, 'home');
});
afterAll(async () => { delete process.env.FTB_MCP_HOME; vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

const connect = async (source: ArchiveSource, options?: Parameters<typeof createServer>[1]) => {
  const archive = new CachedArchive(source);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(async () => archive, options).connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const { isError, content } = await client.callTool({ name, arguments: args }) as any;
    return { isError, content, text: content[0].text as string, get data() { expect(isError, content[0].text).toBeFalsy(); return JSON.parse(content[0].text); } };
  };
};

const solid = (width: number, height: number) => jpeg.encode({ width, height, data: Buffer.alloc(width * height * 4, 200) }, 90).data;
const twoPageTiff = () => {
  const [width, height] = [4, 6], size = width * height * 4;
  const ifd = (index: number) => ({ t256: [width], t257: [height], t258: [8, 8, 8, 8], t259: [1], t262: [2], t273: [1000 + index * size], t277: [4], t278: [height], t279: [size], t284: [1], t338: [1] });
  const file = Buffer.alloc(1000 + 2 * size, 255);
  file.fill(0, 0, 1000);
  Buffer.from(UTIF.encode([ifd(0), ifd(1)] as any)).copy(file);
  return file;
};

describe('finding documents', () => {
  const ids = (search: Parameters<typeof searchDocuments>[2]) => searchDocuments(documents, tree, search).documents.map(document => document.id);
  it('looks at the name, details and people, and filters by role, date and missing names', () => {
    expect(ids({})).toEqual(['d1', 'd2']);
    expect(ids({ text: 'FRONTU dukla' })).toEqual(['d1']);
    expect(ids({ text: 'teta maria' })).toEqual(['d1']);
    expect(ids({ person: 'palo' })).toEqual(['d1']);
    expect(ids({ person: 'palo', role: 'recipient' })).toEqual([]);
    expect(ids({ dateFrom: '1944', dateTo: '1944' })).toEqual(['d1']);
    expect(ids({ undated: true })).toEqual(['d2']);
    expect(ids({ unnamed: true })).toEqual(['d2']);
    expect(ids({ unnamed: false })).toEqual(['d1']);
  });
});

describe('planned changes', () => {
  const [current, empty] = documents as [ArchiveDocument, ArchiveDocument];
  it('fills empty details and links people to the tree', () => {
    const { patch, changed } = planDocumentUpdate(empty, tree, { name: ' Vysvedčenie ', date: '1938', dateUnconfirmed: true, authors: [{ person: 'Pavol Hyža' }, { person: 'Škola Senica', unconfirmed: true }] });
    expect(patch).toEqual({ name: 'Vysvedčenie', date: '1938', unconfirmed: { date: true }, senders: [{ name: 'Pavol Hyža', personId: 'palo' }, { name: 'Škola Senica', unconfirmed: true }] });
    expect(changed).toEqual(['name', 'date', 'date mark', 'authors']);
  });
  it('replaces, clears or drops something only with replace', () => {
    expect(() => planDocumentUpdate(current, tree, { name: 'Iný', location: 'Senica' })).toThrow(/Nothing was saved.*name \("List z frontu"\).*location/);
    expect(() => planDocumentUpdate(current, tree, { notes: '' })).toThrow(/replace/);
    expect(() => planDocumentUpdate(current, tree, { authors: [{ person: 'filip' }] })).toThrow(/would remove Pavol Hyža/);
    expect(() => planDocumentUpdate(current, tree, { dateUnconfirmed: false })).toThrow(/not sure/);
    // A new date is no longer the one the family was unsure about.
    expect(planDocumentUpdate(current, tree, { date: '1945' }, true).patch).toEqual({ date: '1945', unconfirmed: { date: false } });
    // Adding someone keeps the others, with their marks.
    expect(planDocumentUpdate(current, tree, { recipients: [{ person: 'Teta Mária' }, { person: 'anna' }] }).patch).toEqual({ recipients: [{ name: 'Teta Mária', unconfirmed: true }, { name: 'Anna Hyžová', personId: 'anna' }] });
  });
  it('refuses bad or empty input', () => {
    expect(() => planDocumentUpdate(empty, tree, { date: '3.5.1944' })).toThrow(/YYYY/);
    expect(() => planDocumentUpdate(empty, tree, { dateUnconfirmed: true })).toThrow(/no date/);
    expect(() => planDocumentUpdate(current, tree, { name: 'List z frontu' })).toThrow(/Nothing to change/);
  });
});

describe('pages from files', () => {
  it('uses every TIFF page, makes previews, and saves nothing when a file is unreadable', async () => {
    const files = { 'a.tif': twoPageTiff(), 'b.jpg': solid(1280, 640), 'c.png': PNG_1x1, 'bad.jpg': Buffer.from([0xff, 0xd8, 0xff, 0, 0]) };
    for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(dir, name), bytes);
    const at = (name: string) => path.join(dir, name);
    const pages = await prepareDocumentPages([at('a.tif'), at('b.jpg'), at('c.png')]);
    expect(pages.map(item => [item.fileName, item.aspect])).toEqual([['a.jpg', 0.667], ['a.jpg', 0.667], ['b.jpg', 2], ['c.png', 1]]);
    const preview = jpeg.decode(pages[2].thumbnail!);
    expect([preview.width, preview.height]).toEqual([640, 320]);
    expect(pages[3].thumbnail).toBeUndefined();
    await expect(prepareDocumentPages([at('b.jpg'), at('bad.jpg'), 'relative.jpg'])).rejects.toThrow(/Nothing was saved.*bad\.jpg.*absolute path/);
  });
  it('follows the EXIF rotation, and reads sizes from the header of other formats', async () => {
    const exif = Buffer.from([0xff, 0xe1, 0, 34, ...Buffer.from('Exif\0\0'), 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
    const plain = solid(80, 40);
    await writeFile(path.join(dir, 'turned.jpg'), Buffer.concat([plain.subarray(0, 2), exif, plain.subarray(2)]));
    expect((await prepareDocumentPages([path.join(dir, 'turned.jpg')]))[0].aspect).toBe(0.5);
    const webp = Buffer.alloc(30); webp.write('RIFF', 0); webp.write('WEBPVP8X', 8); webp.writeUIntLE(299, 24, 3); webp.writeUIntLE(199, 27, 3);
    expect(imageSize(webp, 'image/webp')).toEqual({ width: 300, height: 200 });
    expect(imageSize(Buffer.alloc(3), 'image/png')).toBeUndefined();
    const readable = jpeg.decode(readableCopy({ mimeType: 'image/jpeg', data: solid(3000, 1500) })!.data);
    expect([readable.width, readable.height]).toEqual([2000, 1000]);
  });
});

describe('tools on an archive folder', () => {
  it('reads documents and their pages, and refuses changes', async () => {
    const folder = path.join(dir, 'archive');
    await mkdir(path.join(folder, 'images'), { recursive: true });
    await writeFile(path.join(folder, 'ancestry_db.json'), '[]');
    await writeFile(path.join(folder, 'ancestry_family_tree.json'), JSON.stringify(tree));
    const empty = await connect(new FolderSource(folder));
    expect((await empty('search_documents')).data).toMatchObject({ total: 0, documents: [] });
    await writeFile(path.join(folder, 'ancestry_documents.json'), JSON.stringify([letter, old]));
    await writeFile(path.join(folder, 'images', 'b.jpg'), solid(8, 8));
    const call = await connect(new FolderSource(folder));
    expect((await call('archive_overview')).data.documents).toBe(2);
    expect((await call('get_document', { documentId: 'd1' })).data).toMatchObject({
      name: 'List z frontu', authors: [{ label: 'Pavol Hyža (1931 - 2004)', personId: 'palo' }], recipients: [{ name: 'Teta Mária', familyUnsure: true }],
      familyUnsureAbout: ['date'], pageCount: 2, pages: [{ page: 1, fileName: 'a.jpg' }, { page: 2, fileName: 'b.jpg' }],
    });
    const { content } = await call('view_document', { documentId: 'd1', pages: [2, 5], version: 'original' });
    expect(content.map((part: any) => part.type)).toEqual(['text', 'image', 'text']);
    expect(content[0].text).toBe('List z frontu, page 2 of 2: original');
    expect(content[2].text).toContain('no such page');
    expect((await call('get_document', { documentId: 'nope' })).text).toContain('No document');
    expect((await call('update_document', { documentId: 'd2', name: 'x' })).text).toContain('only be saved to the hosted archive');
    expect((await call('create_document', { paths: ['C:/x.jpg'] })).text).toContain('only be added to the hosted archive');
  });
});

describe('tools on the hosted archive', () => {
  const credentials: StoredCredentials = {
    firebaseConfig: { apiKey: 'key', authDomain: 'd', projectId: 'demo', storageBucket: 'demo.firebasestorage.app', messagingSenderId: '', appId: '' },
    refreshToken: 'r', email: 'someone@example.com', referer: 'http://localhost:4180/', savedAt: '',
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let docs: Map<string, { fields: any; updateTime: string }>, objects: string[], clock: number, beforePatch: (() => void) | undefined;
  let call: Awaited<ReturnType<typeof connect>>;
  const put = (key: string, value: Record<string, unknown>) => docs.set(key, { fields: encodeFirestoreFields(value), updateTime: `t${++clock}` });
  const get = (key: string) => decodeFirestoreFields(docs.get(key)?.fields) as any;

  beforeEach(async () => {
    docs = new Map(); objects = []; clock = 0; beforePatch = undefined;
    put('documents/d1', letter); put('documents/d2', old); put('archive/familyTree', tree as any);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.host === 'securetoken.googleapis.com') return reply(200, { id_token: 'id', expires_in: '3600' });
      if (url.host === 'firebasestorage.googleapis.com') { objects.push(url.searchParams.get('name')!); return reply(200, { downloadTokens: 'tok' }); }
      const key = decodeURIComponent(url.pathname.split('(default)/documents/')[1]);
      if (!init.method) {
        if (!key.includes('/')) return reply(200, { documents: [...docs].filter(([name]) => name.startsWith(`${key}/`)).map(([name, doc]) => ({ name: `x/${name}`, ...doc })) });
        return docs.has(key) ? reply(200, { name: `x/${key}`, ...docs.get(key) }) : reply(404, {});
      }
      if (url.pathname.endsWith('/documents:commit')) {
        for (const { update, updateMask } of JSON.parse(String(init.body)).writes) {
          const name = update.name.split('(default)/documents/')[1], fields = { ...docs.get(name)?.fields };
          for (const field of updateMask.fieldPaths) if (update.fields[field]) fields[field] = update.fields[field]; else delete fields[field];
          docs.set(name, { fields, updateTime: `t${++clock}` });
        }
        return reply(200, {});
      }
      beforePatch?.(); beforePatch = undefined;
      const current = docs.get(key), expected = url.searchParams.get('currentDocument.updateTime');
      if ((url.searchParams.get('currentDocument.exists') === 'false' && current) || (expected && expected !== current?.updateTime)) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
      const sent = JSON.parse(String(init.body)).fields, mask = url.searchParams.getAll('updateMask.fieldPaths');
      const fields = mask.length ? { ...current?.fields } : sent;
      for (const field of mask) if (sent[field]) fields[field] = sent[field]; else delete fields[field];
      docs.set(key, { fields, updateTime: `t${++clock}` });
      return reply(200, {});
    }));
    call = await connect(new FirestoreSource(credentials, new IdTokenProvider(credentials, async () => undefined)));
  });

  it('names an existing document, touching nothing else, with a backup', async () => {
    expect((await call('update_document', { documentId: 'd2', name: 'Občiansky preukaz' })).data).toMatchObject({ saved: true, changed: ['name'] });
    expect(get('documents/d2')).toEqual({ ...old, name: 'Občiansky preukaz', changedBy: 'someone@example.com', changedVia: 'claude' });
    expect((await call('search_documents', { text: 'preukaz' })).data.total).toBe(1);
    const backups = path.join(dir, 'home', 'backups');
    expect(await readFile(path.join(backups, (await readdir(backups))[0]), 'utf8')).toContain('"target":"documents/d2"');
    expect((await call('update_document', { documentId: 'gone', name: 'x' })).text).toContain('No document with id');
  });

  it('checks the rules again when someone names the document meanwhile', async () => {
    beforePatch = () => put('documents/d2', { ...old, name: 'Rodný list' });
    expect((await call('update_document', { documentId: 'd2', name: 'Preukaz' })).text).toContain('Rodný list');
    expect(get('documents/d2').name).toBe('Rodný list');
    expect((await call('update_document', { documentId: 'd2', name: 'Preukaz', replace: true })).isError).toBeFalsy();
    expect(get('documents/d2').name).toBe('Preukaz');
  });

  it('creates a document the way the app stores it, then adds a page', async () => {
    const scan = path.join(dir, 'scan.jpg');
    await writeFile(scan, solid(30, 40));
    const { documentId, pages } = (await call('create_document', { paths: [scan, scan], name: 'Pohľadnica', date: '1961', authors: [{ person: 'anna' }] })).data;
    expect(pages).toBe(2);
    const saved = get(`documents/${documentId}`);
    expect(saved).toMatchObject({ id: documentId, name: 'Pohľadnica', date: '1961', senders: [{ name: 'Anna Hyžová', personId: 'anna' }], recipients: [], location: '', description: '', notes: '' });
    expect(saved.pages[0]).toEqual({ id: expect.any(String), fileName: 'scan.jpg', aspect: 0.75, originalUrl: expect.stringContaining('alt=media&token=tok'), thumbnailUrl: expect.stringContaining('_thumbnail_') });
    expect(objects).toHaveLength(4);
    expect(objects.every(name => name.startsWith(`documents/${documentId}/`))).toBe(true);

    expect((await call('add_document_pages', { documentId, paths: [scan] })).data).toMatchObject({ added: 1, pageCount: 3 });
    expect(get(`documents/${documentId}`).pages.slice(0, 2)).toEqual(saved.pages);
  });

  it('keeps notes apart from the document, for a new and for an existing one', async () => {
    const scan = path.join(dir, 'scan.jpg');
    await writeFile(scan, solid(30, 40));
    const { documentId } = (await call('create_document', { paths: [scan], notes: 'Transcript' })).data;
    expect(get(`documents/${documentId}`).notes || '').toBe('');
    expect(get(`documentNotes/${documentId}`)).toMatchObject({ notes: 'Transcript', changedBy: 'someone@example.com' });
    await call('update_document', { documentId: 'd2', name: 'Preukaz', notes: 'Found' });
    expect(get('documents/d2')).toMatchObject({ name: 'Preukaz' });
    expect(get('documents/d2').notes || '').toBe('');
    expect(get('documentNotes/d2').notes).toBe('Found');
    expect((await call('get_document', { documentId: 'd2' })).data.notes).toBe('Found');
  });

  it('stores nothing when a detail or file is wrong', async () => {
    const scan = path.join(dir, 'scan.jpg');
    await writeFile(scan, solid(30, 40));
    expect((await call('create_document', { paths: [scan], date: 'vlani' })).isError).toBe(true);
    expect((await call('create_document', { paths: [scan, path.join(dir, 'missing.jpg')] })).isError).toBe(true);
    expect((await call('add_document_pages', { documentId: 'gone', paths: [scan] })).isError).toBe(true);
    expect(objects).toEqual([]);
    expect(docs.size).toBe(3);
  });
});
