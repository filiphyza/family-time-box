import { test, expect } from '@playwright/test';

// The real Firestore and Storage clients against a server played by this file: nothing leaves the computer.
const IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const encode = value => value === null ? { nullValue: null } : Array.isArray(value) ? { arrayValue: { values: value.map(encode) } }
  : typeof value === 'object' ? { mapValue: { fields: encodeFields(value) } } : typeof value === 'number' ? { integerValue: String(value) }
  : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value };
const encodeFields = record => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, encode(value)]));
const decode = value => value.mapValue ? decodeFields(value.mapValue.fields) : value.arrayValue ? (value.arrayValue.values || []).map(decode)
  : 'integerValue' in value ? Number(value.integerValue) : Object.values(value)[0];
const decodeFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));

const serve = async (page, record, collection) => {
  const server = { record, online: true, commits: 0, version: 1, files: new Set(), beforeCommit: null, loseAnswer: false };
  const time = () => new Date(1e12 + server.version * 1000).toISOString();
  await page.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), async route => {
    const request = route.request(), url = new URL(request.url());
    if (!server.online) return route.abort();
    const CORS = { 'access-control-allow-origin': request.headers().origin || '*', 'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*' };
    const json = (body, status = 200) => route.fulfill({ status, headers: CORS, json: body });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.hostname === 'firebasestorage.googleapis.com') {
      const name = url.searchParams.get('name') || decodeURIComponent(url.pathname.split('/o/')[1] || '');
      if (request.method() === 'DELETE') { server.files.delete(name); return route.fulfill({ status: 204, headers: CORS }); }
      if (request.method() === 'POST') server.files.add(name);
      return json({ name, bucket: 'x', downloadTokens: 'token', contentType: 'image/png', size: '1' });
    }
    if (url.pathname.endsWith(':batchGet')) {
      const name = `projects/demo-results/databases/(default)/documents/${collection}/one`;
      return json([server.record ? { found: { name, fields: encodeFields(server.record), createTime: time(), updateTime: time() }, readTime: time() } : { missing: name, readTime: time() }]);
    }
    if (url.pathname.endsWith(':commit')) {
      const { writes = [] } = request.postDataJSON();
      server.beforeCommit?.(); server.beforeCommit = null;
      for (const { currentDocument } of writes) if (currentDocument?.updateTime && Date.parse(currentDocument.updateTime) !== Date.parse(time())) {
        return json({ error: { code: 400, status: 'FAILED_PRECONDITION', message: 'Changed meanwhile' } }, 400);
      }
      for (const { update, updateMask } of writes) if (update) { // the others only check what was read
        const next = decodeFields(update.fields);
        for (const path of updateMask.fieldPaths) {
          const [field, key] = path.split('.');
          if (key && next[field] && key in next[field]) server.record[field] = { ...server.record[field], [key]: next[field][key] };
          else if (key) delete server.record[field]?.[key];
          else if (field in next) server.record[field] = next[field]; else delete server.record[field];
        }
      }
      server.commits++; server.version++;
      if (server.loseAnswer) { server.loseAnswer = false; return route.abort(); }
      return json({ writeResults: writes.map(() => ({ updateTime: time() })), commitTime: time() });
    }
    return route.abort();
  });
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'cloud',
      firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId: 'demo-results', storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
  });
  return server;
};
const photo = { id: 'one', fileName: 'one.png', originalUrl: 'https://example.invalid/one', uploadDate: 1, description: '', location: '', people: ['Anna'], faceTags: [], tags: [], dateOfPhoto: '', notes: 'Notes' };
const letter = { id: 'one', name: 'Letter', uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: 'Notes',
  pages: [{ id: 'p1', fileName: '1.png', originalUrl: 'https://example.invalid/1' }] };
/** Saves a description, or a restored image, the way the app does; the stored record decides. */
const savePhotoResult = (page, image) => page.evaluate(async image => {
  const { storageService } = await import('/services/storageService.ts');
  return storageService.saveAiResult(storageService.archiveKey(), 'one', image, (stored, images) => {
    if (!stored) throw new Error('gone');
    if (stored.description || stored.restoredUrl) throw new Error('newer');
    return { ...stored, ...images, ...(image ? {} : { description: 'Paid for.' }) };
  }).then(() => 'saved', error => error.code || error.message);
}, image);
const saveDocumentResult = page => page.evaluate(async image => {
  const { storageService } = await import('/services/storageService.ts');
  return storageService.saveDocumentResult(storageService.archiveKey(), 'one', image, stored => {
    if (!stored?.pages.some(item => item.id === 'p1')) throw new Error('gone');
  }, (document, images) => ({ ...document, pages: document.pages.map(item => item.id === 'p1' ? { ...item, ...images } : item) }))
    .then(() => 'saved', error => error.code || error.message);
}, IMAGE);

test('cloud: a result is written on top of the record on the server, and only its own field', async ({ page }) => {
  const server = await serve(page, { ...photo, location: 'Trnava' }, 'photos');
  expect(await savePhotoResult(page, null)).toBe('saved');
  expect(server.record).toEqual({ ...photo, location: 'Trnava', description: 'Paid for.' });
  expect(server.commits).toBe(1);
});

test('cloud: what another device saves between reading and writing wins', async ({ page }) => {
  const server = await serve(page, { ...photo }, 'photos');
  server.beforeCommit = () => { server.record.description = 'Family text'; server.version++; };
  expect(await savePhotoResult(page, null)).toBe('newer');
  expect(server.record).toEqual({ ...photo, description: 'Family text' });
  expect(server.commits).toBe(0);
});

test('cloud: a restoration gets a file of its own, and an unused one is removed', async ({ page }) => {
  const server = await serve(page, { ...photo }, 'photos');
  expect(await savePhotoResult(page, IMAGE)).toBe('saved');
  expect(server.record.restoredUrl).toMatch(/photos%2Fone%2Frestored-/);
  expect(server.record).toMatchObject({ thumbnailSource: 'restored', notes: 'Notes' });
  const files = [...server.files];
  expect(files).toHaveLength(2);
  expect(await savePhotoResult(page, IMAGE)).toBe('newer');
  expect([...server.files]).toEqual(files);
});

test('cloud: removing the restoration clears its fields and makes a preview of the original', async ({ page }) => {
  const restored = { ...photo, originalUrl: IMAGE, restoredUrl: 'https://example.invalid/restored', thumbnailUrl: 'https://example.invalid/thumbnail', thumbnailSource: 'restored' };
  const server = await serve(page, structuredClone(restored), 'photos');
  server.record.location = 'Trnava'; // saved on another device
  expect(await page.evaluate(async source => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.removeRestored(storageService.archiveKey(), source, (stored, images) => ({ ...stored, ...images }))
      .then(() => 'saved', error => error.code || error.message);
  }, restored)).toBe('saved');
  const { restoredUrl, thumbnailUrl, thumbnailSource, ...rest } = server.record;
  expect(rest).toEqual({ ...photo, originalUrl: IMAGE, location: 'Trnava' });
  expect(restoredUrl).toBeUndefined();
  expect(thumbnailUrl).toMatch(/photos%2Fone%2Fthumbnail-/);
  expect(thumbnailSource).toBe('original');
});

test('cloud: a page added elsewhere stays when a restored page is saved', async ({ page }) => {
  const server = await serve(page, structuredClone(letter), 'documents');
  const added = { id: 'p2', fileName: '2.png', originalUrl: 'https://example.invalid/2' };
  server.beforeCommit = () => { server.record.pages.unshift(added); server.version++; };
  expect(await saveDocumentResult(page)).toBe('saved');
  expect(server.record.pages).toEqual([added, { ...letter.pages[0], aspect: 1, restoredUrl: expect.stringContaining('restored_'), thumbnailUrl: expect.stringContaining('thumbnail_') }]);
  expect({ ...server.record, pages: letter.pages }).toEqual(letter);
});

test('cloud: removing a restored page goes back to its original, keeps other pages and erases the unused files', async ({ page }) => {
  const other = { id: 'p2', fileName: '2.png', originalUrl: 'https://example.invalid/2', restoredUrl: 'https://example.invalid/2r' };
  const server = await serve(page, structuredClone(letter), 'documents');
  server.record.pages = [{ ...letter.pages[0], originalUrl: IMAGE }];
  expect(await saveDocumentResult(page)).toBe('saved');
  const before = [...server.files];
  expect(before).toHaveLength(2);
  server.record.pages.push(other); // on another device
  server.version++;
  expect(await page.evaluate(async image => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.saveDocumentResult(storageService.archiveKey(), 'one', null, () => {}, (document, images) => ({ ...document, pages: document.pages.map(item => {
      if (item.id !== 'p1') return item;
      const { restoredUrl, ...original } = item;
      return { ...original, ...images };
    }) }), image).then(() => 'saved', error => error.code || error.message);
  }, IMAGE)).toBe('saved');
  expect(server.record.pages).toEqual([{ ...letter.pages[0], originalUrl: IMAGE, aspect: 1, thumbnailUrl: expect.stringContaining('thumbnail_') }, other]);
  expect(server.files.size).toBe(1);
  expect(before).not.toContain([...server.files][0]);
});

test('cloud: offline, a result is refused and never written later over what is there by then', async ({ page }) => {
  test.setTimeout(60_000);
  const server = await serve(page, { ...photo }, 'photos');
  server.online = false;
  expect(await savePhotoResult(page, null)).toBe('unavailable');
  // Nothing waits in the offline copy of the archive either.
  expect(await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const source = await (await fetch('/services/storageService.ts')).text();
    const fs = await import(source.match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    await fs.disableNetwork(storageService.adapter.db);
    return Promise.race([fs.waitForPendingWrites(storageService.adapter.db).then(() => 'none'), new Promise(resolve => setTimeout(() => resolve('waiting'), 3000))]);
  })).toBe('none');
  server.record.description = 'Family text';
  server.online = true;
  expect(await savePhotoResult(page, null)).toBe('newer');
  expect(server.record.description).toBe('Family text');
  expect(server.commits).toBe(0);
});

test('cloud: a restored page whose answer was lost is saved, and keeps its files', async ({ page }) => {
  const server = await serve(page, structuredClone(letter), 'documents');
  server.loseAnswer = true;
  expect(await page.evaluate(async image => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.saveDocumentResult(storageService.archiveKey(), 'one', image, stored => {
      if (stored.pages[0].restoredUrl) throw new Error('newer');
    }, (document, images) => ({ ...document, pages: document.pages.map(item => ({ ...item, ...images })) })).then(() => 'saved', error => error.code || error.message);
  }, IMAGE)).toBe('saved');
  const [{ restoredUrl, thumbnailUrl }] = server.record.pages;
  expect([restoredUrl, thumbnailUrl].map(address => decodeURIComponent(new URL(address).pathname.split('/o/')[1])).filter(name => !server.files.has(name))).toEqual([]);
});
