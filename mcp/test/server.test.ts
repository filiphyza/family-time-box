import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CachedArchive } from '../src/archive';
import { FolderSource } from '../src/folderSource';
import { createServer, MAX_IMAGE_BYTES } from '../src/server';
import { instructions } from '../src/tools';
import { rawPhotos, tree } from './fixtures';

let folder: string;
let client: Client;
const thumbnail = Buffer.from('RIFF\0\0\0\0WEBPVP8 fake', 'binary');

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'ftb-mcp-'));
  await mkdir(path.join(folder, 'images'));
  await writeFile(path.join(folder, 'ancestry_db.json'), JSON.stringify(rawPhotos));
  await writeFile(path.join(folder, 'ancestry_family_tree.json'), JSON.stringify(tree));
  await writeFile(path.join(folder, 'images', 'p1_thumbnail.webp'), thumbnail);
  await writeFile(path.join(folder, 'images', 'p1_original.jpg'), Buffer.alloc(MAX_IMAGE_BYTES + 1));
  await writeFile(path.join(folder, 'images', 'p2_restored.jpg'), Buffer.from([0xff, 0xd8, 0xff]));

  const server = createServer(async () => new CachedArchive(new FolderSource(folder)));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client?.close();
  await rm(folder, { recursive: true, force: true });
});

const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }>;
const parsed = async (name: string, args: Record<string, unknown> = {}) => {
  const result = await call(name, args);
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text!);
};

describe('MCP server', () => {
  it('offers read, suggestion, direct edit and upload tools, plus usage instructions', async () => {
    const { tools } = await client.listTools();
    const readTools = ['archive_overview', 'get_document', 'get_family_tree', 'get_person', 'get_photo', 'list_people', 'list_series', 'list_tree_suggestions', 'search_documents', 'search_photos', 'view_document', 'view_photo'];
    const suggestionTools = ['suggest_face_name', 'suggest_person_details', 'suggest_photo_details', 'suggest_relative', 'withdraw_suggestion'];
    expect(tools.map(tool => tool.name).sort()).toEqual([...readTools, ...suggestionTools, 'add_document_pages', 'add_photo_notes', 'create_document', 'create_series', 'dissolve_series', 'edit_photo_note', 'mark_photo_unconfirmed', 'set_needs_rescan', 'update_document', 'update_file_details', 'update_series', 'upload_photos'].sort());
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(readTools.includes(tool.name));
    for (const tool of tools) if (tool.name.startsWith('suggest_')) expect(tool.annotations?.destructiveHint).toBe(false);
    expect(client.getInstructions()).toContain('only ever suggestions');
    expect(client.getInstructions()).toContain('upload_photos');
  });

  it('says what the answers about series mean and how to go on', async () => {
    const { tools } = await client.listTools(), about = (tool: string) => tools.find(({ name }) => name === tool)!.description!;
    for (const tool of ['create_series', 'update_series', 'dissolve_series']) expect(about(tool)).toContain('"saved" says whether this call changed anything');
    for (const tool of ['update_series', 'dissolve_series']) expect(about(tool)).toContain('with the id of the series');
    expect(about('dissolve_series')).toContain('"There is no series"');
  });

  it('says that the direct edits save at once, and where file data belongs', async () => {
    const { tools } = await client.listTools(), about = (tool: string) => tools.find(({ name }) => name === tool)!.description!;
    for (const tool of ['set_needs_rescan', 'update_file_details', 'edit_photo_note']) {
      expect(about(tool)).toMatch(/at once \(no review\), so only when the user asked for this change; then say what was saved/);
      expect(client.getInstructions()).toContain(tool);
    }
    for (const tool of ['suggest_photo_details', 'add_photo_notes', 'update_file_details']) expect(about(tool)).toMatch(/File data .*belongs? in|File data .*belongs here/);
  });

  it('keeps the instructions short, as some clients cut them off, and names every tool that saves at once', async () => {
    for (const local of [true, false]) expect(instructions(local).length, instructions(local)).toBeLessThanOrEqual(2000);
    for (const { name, annotations } of (await client.listTools()).tools)
      if (!annotations?.readOnlyHint && !/^(suggest|withdraw)_/.test(name)) expect(instructions(true)).toMatch(new RegExp(`save at once, without review: [^\\n]*\\b${name}\\b`));
    expect(instructions(false)).not.toMatch(/upload_photos|create_document|add_document_pages/);
  });

  it('says that its uploads keep the file details, and how to add a better scan', async () => {
    const { description, inputSchema } = (await client.listTools()).tools.find(({ name }) => name === 'upload_photos')!;
    for (const text of [description!, client.getInstructions()!]) expect(text).toContain('file details');
    expect(client.getInstructions()).toContain('rescanOf');
    expect(Object.keys(inputSchema.properties!)).toContain('rescanOf');
  });

  it('refuses uploads when reading an archive folder', async () => {
    const result = await call('upload_photos', { paths: ['C:/x.jpg'] });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('only be uploaded to the hosted archive');
  });

  it('refuses suggestions when reading an archive folder', async () => {
    const result = await call('suggest_photo_details', { photoId: 'p3', date: '1975' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('only be saved to the hosted archive');
    expect((await parsed('list_tree_suggestions')).suggestions).toEqual([]);
  });

  it('answers searches and details from the folder archive', async () => {
    expect((await parsed('archive_overview')).photos).toBe(4);
    expect((await parsed('search_photos', { location: 'senica' })).photos.map((photo: { id: string }) => photo.id)).toEqual(['p1', 'p4']);
    expect((await parsed('get_photo', { photoId: 'p1' })).detectedFaces).toBe(3);
    expect((await parsed('get_person', { person: 'Filip Hyža', relativeTo: 'Ján Hyža' })).relationshipAsSeenFrom.relationship).toBe('Son');
    expect((await parsed('list_people', { query: 'hyz' })).people).toHaveLength(5);
    expect((await parsed('get_family_tree', { focus: 'palo', steps: 1 })).peopleCount).toBe(3);
  });

  it('offers the series and rescan filters', async () => {
    expect((await parsed('search_photos', { needsRescan: false })).total).toBe(4);
    expect(await parsed('search_photos', { needsRescan: true })).toMatchObject({ total: 0 });
    expect((await call('search_photos', { series: 'Svadba' })).content[0].text).toContain('no series');
    expect(await parsed('get_photo', { photoId: 'p1' })).toMatchObject({ needsRescan: false });
  });

  it('reports bad input as a tool error', async () => {
    const result = await call('get_photo', { photoId: 'missing' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No photo');
    expect((await call('search_photos', { dateFrom: 'yesterday' })).isError).toBe(true);
  });

  it('returns images, and falls back when a version is missing or too large', async () => {
    const result = await call('view_photo', { photoIds: ['p1', 'p2', 'p3', 'nope'] });
    const images = result.content.filter(part => part.type === 'image');
    const texts = result.content.filter(part => part.type === 'text').map(part => part.text);
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ mimeType: 'image/webp', data: thumbnail.toString('base64') });
    expect(texts[0]).toContain('p1 (1994-06, Senica): thumbnail');
    expect(texts[1]).toMatch(/p2 .*no image .*no thumbnail version; original could not be loaded/);
    expect(texts[2]).toMatch(/p3 .*no image/);
    expect(texts[3]).toBe('nope: no such photo.');

    const large = await call('view_photo', { photoIds: ['p1'], version: 'original' });
    expect(large.content[0].text).toMatch(/thumbnail \(original is too large to send/);

    const restored = await call('view_photo', { photoIds: ['p2'], version: 'restored' });
    expect(restored.content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });

    expect((await call('view_photo', { photoIds: ['p1', 'p2', 'p3'], version: 'original' })).isError).toBe(true);
  });

  it('never serves files outside the archive folder', async () => {
    const source = new FolderSource(folder);
    await expect(source.loadImage('../outside.jpg')).rejects.toThrow(/outside the archive/);
  });
});
