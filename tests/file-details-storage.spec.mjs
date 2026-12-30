import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp, photo } from './cloud-app.mjs';

const SCAN = 'one-legacy-v1', by = { changedBy: addressOf('anna'), changedVia: 'app' };
const DETAILS = { fileName: 'img100.tif', originalScan: 'img100', comment: 'At the lake 1975', keywords: ['Lake', 'Summer'], camera: { make: 'Vzor', model: 'V1' } };
const kept = () => JSON.parse(JSON.stringify(archive({
  photos: { one: photo('one', { description: 'Garden', notes: undefined }), two: photo('two', { description: 'Lake', notes: undefined }) },
  photoNotes: { one: { notes: 'Album 3' } }, photoFiles: { one: { scans: { [SCAN]: DETAILS } } },
})));
const writesTo = (server, collection) => server.written.filter(({ path }) => path.startsWith(`${collection}/`));

/** Keeps the photo on the page as it is stored now, for `save`. */
const read = (page, id = 'one') => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return window.known = await storageService.refreshPhoto(id);
}, id);
/** Saves these fields of a scan, or of the photo, as an edit of what `read` kept. A null field is emptied. */
const save = (page, { scan, details = {}, ...fields }) => page.evaluate(async ({ scan, details, fields }) => {
  const { storageService } = await import('/services/storageService.ts'), { known } = window;
  const values = Object.fromEntries(Object.entries(details).map(([field, value]) => [field, value ?? undefined]));
  window.known = await storageService.savePhoto({ ...known, ...fields, ...(scan ? { fileDetails: { ...known.fileDetails, [scan]: { ...known.fileDetails?.[scan], ...values } } } : {}) }, known);
  return window.known;
}, { scan, details, fields });
const add = (page, added) => page.evaluate(async added => {
  const { storageService } = await import('/services/storageService.ts');
  return storageService.savePhoto(added);
}, added);
const unavailable = page => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.fileDetailsUnavailable());

test('changes are compared by scan and field, lists and groups as one', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { applyPhotoChanges, photoChanges } = await import('/utils/photoChanges.ts');
    const before = { fileDetails: { a: { fileName: 'a.tif', back: 'Old', keywords: ['x'], camera: { make: 'M', model: '1' } }, b: { fileName: 'b.tif' } } };
    const after = { fileDetails: { a: { fileName: 'a.tif', path: 'c/a.tif', keywords: ['x', 'y'], camera: { make: 'N' } }, c: { fileName: 'c.tif' } } };
    const changes = photoChanges(before, after), other = { fileDetails: { a: { ...before.fileDetails.a, title: 'Elsewhere' }, b: before.fileDetails.b } };
    return { changes, applied: applyPhotoChanges(other, changes), twice: applyPhotoChanges(applyPhotoChanges(other, changes), changes), first: applyPhotoChanges({}, photoChanges({}, after)), before, after };
  });
  const change = (path, value) => ({ path: ['fileDetails', ...path], value });
  expect(result.changes).toHaveLength(6);
  expect(result.changes).toEqual(expect.arrayContaining([change(['a', 'back'], undefined), change(['a', 'path'], 'c/a.tif'), change(['a', 'keywords'], ['x', 'y']), change(['a', 'camera'], { make: 'N' }), change(['b'], undefined), change(['c', 'fileName'], 'c.tif')]));
  expect(result.applied).toEqual({ fileDetails: { a: { ...result.after.fileDetails.a, title: 'Elsewhere' }, c: { fileName: 'c.tif' } } });
  expect(result.twice).toEqual(result.applied);
  expect(result.first).toEqual(result.after);
  expect(result.before.fileDetails.a.back).toBe('Old');
});

test('a new photo and its details are saved in one step, in two records', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  const scans = { 'new-legacy-v1': { ...DETAILS, camera: { make: 'Vzor' } } };
  const saved = await add(page, photo('new', { notes: 'Attic', fileDetails: { 'new-legacy-v1': { ...DETAILS, title: undefined, camera: { make: 'Vzor', model: undefined } } } }));
  expect(saved.fileDetails).toEqual(scans);
  expect(records.photoFiles.new).toEqual({ scans, ...by });
  expect(records.photos.new).toMatchObject({ id: 'new', ...by });
  expect(records.photos.new).not.toHaveProperty('fileDetails');
  expect(server.sent.filter(body => body.includes('/photoFiles/new"') && body.includes('/photos/new"') && body.includes('/photoNotes/new"'))).toHaveLength(1);
  await add(page, photo('plain'));
  expect(records.photoFiles.plain).toBeUndefined(); // nothing to keep
});

test('an edit writes only the fields that changed', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  expect((await read(page)).fileDetails).toEqual({ [SCAN]: DETAILS });
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  expect(writesTo(server, 'photoFiles')).toEqual([{ path: 'photoFiles/one', fields: { scans: { [SCAN]: { back: 'To Eva' } }, ...by } }]);
  expect(records.photoFiles.one).toEqual({ scans: { [SCAN]: { ...DETAILS, back: 'To Eva' } }, ...by });
  // A group is replaced whole, and an emptied field goes.
  await save(page, { scan: SCAN, details: { back: null, originalScan: null, camera: { make: 'Iný' } } });
  const { originalScan: _, ...rest } = DETAILS;
  expect(records.photoFiles.one.scans).toEqual({ [SCAN]: { ...rest, camera: { make: 'Iný' } } });
  expect(records.photos.one).not.toHaveProperty('fileDetails');
});

test('the first details of a photo make their record', async ({ page }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await read(page, 'two');
  await save(page, { scan: 'two-legacy-v1', details: { fileName: 'two.png', back: '1975' } });
  expect(records.photoFiles.two).toEqual({ scans: { 'two-legacy-v1': { fileName: 'two.png', back: '1975' } }, ...by });
  expect(records.photos.two).not.toHaveProperty('fileDetails');
});

test('two pages that edit different fields both survive', async ({ page, context }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: kept() });
  const other = await context.newPage(); await other.goto('/');
  await other.locator('.rk-gallery img').first().waitFor();
  await read(page); await read(other);
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  await save(other, { scan: SCAN, details: { path: 'Archive/1975/img100.tif' } });
  expect(records.photoFiles.one.scans[SCAN]).toEqual({ ...DETAILS, back: 'To Eva', path: 'Archive/1975/img100.tif' });
  expect((await read(page)).fileDetails[SCAN]).toMatchObject({ back: 'To Eva', path: 'Archive/1975/img100.tif' });
});

test('saving the notes or a description leaves the details alone', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await read(page);
  await save(page, { notes: 'Album 4' });
  await save(page, { description: 'Orchard' });
  expect(records.photoNotes.one.notes).toBe('Album 4');
  expect(records.photos.one.description).toBe('Orchard');
  expect(writesTo(server, 'photoFiles')).toEqual([]);
  expect(records.photoFiles.one).toEqual({ scans: { [SCAN]: DETAILS } });
});

test('details of a photo that was deleted elsewhere are not brought back', async ({ page }) => {
  const { records } = await openCloudApp(page, { data: kept() });
  await read(page);
  delete records.photos.one; delete records.photoFiles.one;
  await expect(save(page, { scan: SCAN, details: { back: 'To Eva' } })).rejects.toThrow();
  expect(records.photoFiles.one).toBeUndefined();
});

test('a relative does not even ask for the details', async ({ page }) => {
  const { server } = await openCloudApp(page, { role: 'relative', data: kept() });
  const shown = await read(page);
  expect(shown.description).toBe('Garden');
  expect(shown).not.toHaveProperty('fileDetails');
  expect(server.sent.join()).toContain('"photos"');
  expect(server.sent.join()).not.toContain('photoFiles');
});

test('when the details are refused, the photos are there and new ones are saved without details', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  expect(await unavailable(page)).toBe(false);
  const warnings = [];
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('file details')) warnings.push(message.text()); });
  server.deniedLists.push('photoFiles');
  await page.reload();
  await expect(page.locator('.rk-gallery img')).toHaveCount(2);
  expect(await unavailable(page)).toBe(true);
  const shown = await read(page);
  expect(shown).toMatchObject({ description: 'Garden', notes: 'Album 3' });
  expect(shown).not.toHaveProperty('fileDetails');
  expect(warnings).toHaveLength(1);

  for (const id of ['new', 'newer']) expect(await add(page, photo(id, { fileDetails: { [`${id}-legacy-v1`]: DETAILS } }))).not.toHaveProperty('fileDetails');
  await save(page, { description: 'Orchard', scan: SCAN, details: { back: 'Unseen' } });
  expect(records.photos).toMatchObject({ one: { description: 'Orchard' }, new: { id: 'new' }, newer: { id: 'newer' } });
  for (const record of Object.values(records.photos)) expect(record).not.toHaveProperty('fileDetails');
  expect(writesTo(server, 'photoFiles')).toEqual([]);
  expect(records.photoFiles).toEqual({ one: { scans: { [SCAN]: DETAILS } } });
  expect(warnings).toHaveLength(2);

  // The rule was published meanwhile.
  server.deniedLists.length = 0;
  await page.evaluate(async () => { await (await import('/services/storageService.ts')).storageService.loadPhotos(); });
  expect(await unavailable(page)).toBe(false);
  expect((await read(page)).fileDetails).toEqual({ [SCAN]: DETAILS });
});

test('details that cannot be read again stay as they were loaded', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  server.deniedRecords.push('photoFiles');
  records.photos.one.description = 'Orchard';
  expect(await read(page)).toMatchObject({ description: 'Orchard', fileDetails: { [SCAN]: DETAILS } });
  expect(await unavailable(page)).toBe(false);
});

test('a photo is not saved when its details fail for another reason', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  server.denied = true;
  await expect(add(page, photo('new', { fileDetails: { 'new-legacy-v1': DETAILS } }))).rejects.toThrow();
  expect(records.photos.new).toBeUndefined();
});

test('no way of changing a photo puts details in the record that relatives read', async ({ page }) => {
  const { records } = await openCloudApp(page, { data: kept() });
  await read(page);
  const changes = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.changePhoto(storageService.archiveKey(), 'one', stored => ({ ...stored, description: 'Orchard', fileDetails: window.known.fileDetails }));
  });
  expect(changes).toContainEqual({ path: ['description'], value: 'Orchard' });
  expect(changes.map(({ path }) => path[0])).not.toContain('fileDetails'); // the page would show what was not saved
  expect(records.photos.one.description).toBe('Orchard');
  expect(records.photos.one).not.toHaveProperty('fileDetails');
  await read(page);
  const turned = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.rotatePhoto(window.known, 1);
  });
  expect(turned.fileDetails).toEqual({ [SCAN]: DETAILS });
  expect(records.photos.one.originalRevision).not.toBe('legacy-v1');
  expect(records.photos.one).not.toHaveProperty('fileDetails');
});

test('the details go with a deleted photo, also when it was joined into another one', async ({ page }) => {
  const data = kept();
  data['demo-roles'].photoFiles.two = { scans: { 'two-legacy-v1': { fileName: 'two.png' } } };
  const { records } = await openCloudApp(page, { data });
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const [one, two] = [await storageService.refreshPhoto('one'), await storageService.refreshPhoto('two')];
    await storageService.joinPhotos(storageService.archiveKey(), two, one, null, { fields: {}, faces: {} }, async () => {});
  });
  expect(records.photos.one).toBeUndefined();
  expect(records.photoFiles.one).toBeUndefined();
  expect(records.photos.two.mergedIds).toEqual(['one']);
  expect(records.photos.two).not.toHaveProperty('fileDetails');
  await page.evaluate(async () => { await (await import('/services/storageService.ts')).storageService.deletePhoto('two'); });
  expect(records.photos.two).toBeUndefined();
  expect(records.photoFiles.two).toBeUndefined();
});

for (const kind of ['browser', 'folder']) test(`the details are in the photo and there after a reload: ${kind}`, async ({ page }) => {
  await page.goto('/');
  if (kind === 'folder') await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('details-archive', { create: true });
    window.showDirectoryPicker = async () => folder;
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    if (!await storageService.connectFileSystem()) throw new Error('No folder');
  });
  await add(page, photo('one', { fileDetails: { [SCAN]: DETAILS } }));
  await read(page);
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  await page.reload();
  await expect(page.locator('.rk-gallery img')).toHaveCount(1);
  expect((await read(page)).fileDetails).toEqual({ [SCAN]: { ...DETAILS, back: 'To Eva' } });
  expect(await unavailable(page)).toBe(false);
});
