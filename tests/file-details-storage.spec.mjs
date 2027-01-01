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
/** Opens the archive once more while nobody can read the details; `records`: also not those of a single photo. */
const reopenWithout = async (page, server, { records = true } = {}) => {
  server.deniedLists.push('photoFiles');
  if (records) server.deniedRecords.push('photoFiles');
  await page.reload();
  await page.locator('.rk-gallery img').first().waitFor();
  expect(await unavailable(page)).toBe(true);
};
const join = (page, keptId, removedId) => page.evaluate(async ([keptId, removedId]) => {
  const { storageService } = await import('/services/storageService.ts');
  const [stays, goes] = [await storageService.refreshPhoto(keptId), await storageService.refreshPhoto(removedId)];
  await storageService.joinPhotos(storageService.archiveKey(), stays, goes, null, { fields: {}, faces: {} }, async () => {});
}, [keptId, removedId]);
const setOnline = (page, online) => page.evaluate(async online => {
  const { storageService } = await import('/services/storageService.ts');
  const firestore = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
  await (online ? firestore.enableNetwork : firestore.disableNetwork)(storageService.adapter.db);
}, online);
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
  const saved = await add(page, photo('new', { notes: 'Attic', fileDetails: { other: { fileName: 'other.tif' }, 'new-legacy-v1': { ...DETAILS, title: undefined, camera: { make: 'Vzor', model: undefined } } } }));
  // Under the name that the scan got while it was saved; those of another scan stay where they are.
  const scans = { other: { fileName: 'other.tif' }, [saved.originalRevision]: { ...DETAILS, camera: { make: 'Vzor' } } };
  expect(saved.originalRevision).not.toBe('legacy-v1');
  expect(saved.fileDetails).toEqual(scans);
  expect(records.photoFiles.new).toEqual({ scans, ...by });
  expect(records.photos.new).toMatchObject({ id: 'new', ...by });
  expect(records.photos.new).not.toHaveProperty('fileDetails');
  expect(server.sent.filter(body => body.includes('/photoFiles/new"') && body.includes('/photos/new"') && body.includes('/photoNotes/new"'))).toHaveLength(1);
  await page.reload();
  await page.locator('.rk-gallery img').first().waitFor();
  expect(await page.evaluate(async photo => (await import('/utils/fileDetails.ts')).detailsOfShownScan(photo), await read(page, 'new'))).toEqual(scans[saved.originalRevision]);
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

/** Tabs of one browser share their reads, so only another browser is like another device. */
const secondDevice = async (browser, data) => {
  const { baseURL, storageState } = test.info().project.use;
  const other = await (await browser.newContext({ baseURL, storageState })).newPage();
  await openCloudApp(other, { role: 'editor', data });
  return other;
};

test('two devices that edit different fields both survive', async ({ page, browser }) => {
  const data = kept(), { records } = await openCloudApp(page, { role: 'editor', data });
  const other = await secondDevice(browser, data);
  await read(page); await read(other);
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  await save(other, { scan: SCAN, details: { path: 'Archive/1975/img100.tif' } });
  expect(records.photoFiles.one.scans[SCAN]).toEqual({ ...DETAILS, back: 'To Eva', path: 'Archive/1975/img100.tif' });
  expect((await read(page)).fileDetails[SCAN]).toMatchObject({ back: 'To Eva', path: 'Archive/1975/img100.tif' });
});

test('reading a photo again does not settle for an older read that is still under way', async ({ page, browser }) => {
  const data = kept(), { server } = await openCloudApp(page, { role: 'editor', data });
  const other = await secondDevice(browser, data);
  await read(page); await read(other);
  let asked, release;
  const isAsked = new Promise(resolve => { asked = resolve; }), released = new Promise(resolve => { release = resolve; });
  server.late = collection => { if (collection !== 'photoFiles') return undefined; server.late = null; asked(); return released; };
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  await isAsked; // the page renews its offline copy
  await save(other, { scan: SCAN, details: { path: 'Archive/1975/img100.tif' } });
  const again = read(page);
  await page.waitForTimeout(300);
  release();
  expect((await again).fileDetails[SCAN]).toMatchObject({ back: 'To Eva', path: 'Archive/1975/img100.tif' });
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
  await reopenWithout(page, server);
  await expect(page.locator('.rk-gallery img')).toHaveCount(2);
  const shown = await read(page);
  expect(shown).toMatchObject({ description: 'Garden', notes: 'Album 3' });
  expect(shown).not.toHaveProperty('fileDetails');
  expect(warnings).toHaveLength(1);

  for (const id of ['new', 'newer']) expect(await add(page, photo(id, { fileDetails: { [`${id}-legacy-v1`]: DETAILS } }))).not.toHaveProperty('fileDetails');
  // Without them, the faces need not wait for a name from the file.
  const waiting = await add(page, photo('named', { fileDetails: { 'named-legacy-v1': DETAILS }, autoSuggestions: { faces: true, metadata: true, file: true } }));
  for (const saved of [waiting, records.photos.named]) expect(saved.autoSuggestions).toEqual({ faces: true, metadata: true, file: false });
  delete records.photos.named;
  // An edit of the details alone is not saved, and says so; of others with it, only the details are left out.
  await expect(save(page, { scan: SCAN, details: { back: 'Unseen' } })).rejects.toThrow('could not be read');
  expect(await save(page, { description: 'Orchard', scan: SCAN, details: { back: 'Unseen' } })).not.toHaveProperty('fileDetails');
  expect(records.photos).toMatchObject({ one: { description: 'Orchard' }, new: { id: 'new' }, newer: { id: 'newer' } });
  for (const record of Object.values(records.photos)) expect(record).not.toHaveProperty('fileDetails');
  expect(writesTo(server, 'photoFiles')).toEqual([]);
  expect(records.photoFiles).toEqual({ one: { scans: { [SCAN]: DETAILS } } });
  expect(warnings).toHaveLength(2);

  // The rule was published meanwhile.
  server.deniedLists.length = server.deniedRecords.length = 0;
  await page.evaluate(async () => { await (await import('/services/storageService.ts')).storageService.loadPhotos(); });
  expect(await unavailable(page)).toBe(false);
  expect((await read(page)).fileDetails).toEqual({ [SCAN]: DETAILS });
});

test('a new photo keeps its details when only the list of them could not be read', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await reopenWithout(page, server, { records: false });
  const added = await add(page, photo('new', { fileDetails: { 'new-legacy-v1': DETAILS } })), scans = { [added.originalRevision]: DETAILS };
  expect(added.fileDetails).toEqual(scans);
  expect(records.photoFiles.new).toEqual({ scans, ...by });
  expect(await unavailable(page)).toBe(true); // those of the other photos are still missing
  // Of a later edit, the details are left out, and the page keeps those that are stored.
  const edited = await page.evaluate(async added => {
    const { storageService } = await import('/services/storageService.ts');
    const known = await storageService.savePhoto(added);
    return storageService.savePhoto({ ...known, description: 'Orchard', fileDetails: { [known.originalRevision]: { ...known.fileDetails[known.originalRevision], back: 'Unsaved' } } }, known);
  }, photo('last', { fileDetails: { 'last-legacy-v1': DETAILS } }));
  expect(edited.description).toBe('Orchard');
  expect(edited.fileDetails).toEqual({ [edited.originalRevision]: DETAILS });
  expect(records.photoFiles.last.scans).toEqual({ [edited.originalRevision]: DETAILS });
});

test('without a connection, no details on this device do not mean that there are none', async ({ page }) => {
  const data = kept(), { photoFiles } = data['demo-roles'];
  delete data['demo-roles'].photoFiles; // this device has never seen any
  const { records } = await openCloudApp(page, { role: 'editor', data });
  expect(await unavailable(page)).toBe(false);
  await setOnline(page, false);
  const load = () => page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadPhotos()).length);
  expect(await load()).toBe(2);
  expect(await unavailable(page)).toBe(true);
  // Back again: what is uploaded now has its details.
  records.photoFiles = photoFiles;
  await setOnline(page, true);
  const added = await add(page, photo('new', { fileDetails: { 'new-legacy-v1': DETAILS } }));
  expect(added.fileDetails).toEqual({ [added.originalRevision]: DETAILS });
  expect(records.photoFiles.new.scans).toEqual(added.fileDetails);
  expect(await load()).toBe(3);
  expect(await unavailable(page)).toBe(false);
});

test('an edit of nothing but the details is not taken for a saved one on an old photo without a revision', async ({ page }) => {
  const data = kept();
  delete data['demo-roles'].photos.one.originalRevision;
  const { server, records } = await openCloudApp(page, { role: 'editor', data });
  await reopenWithout(page, server);
  await read(page);
  await expect(save(page, { scan: SCAN, details: { back: 'Unseen' } })).rejects.toThrow('could not be read');
  expect(writesTo(server, 'photos')).toEqual([]);
  await save(page, { description: 'Orchard' });
  expect(records.photos.one.description).toBe('Orchard');
});

for (const refused of [false, true]) test(`a photo deleted by hand takes its unread details along${refused ? ', and goes also when they cannot be deleted' : ''}`, async ({ page }) => {
  const { server, records } = await openCloudApp(page, { data: kept() });
  await reopenWithout(page, server);
  if (refused) server.refuse = body => body.includes('/photoFiles/');
  await page.evaluate(async () => { await (await import('/services/storageService.ts')).storageService.deletePhoto('one'); });
  expect(records.photos.one).toBeUndefined();
  expect(records.photoNotes.one).toBeUndefined();
  if (refused) expect(records.photoFiles.one).toEqual({ scans: { [SCAN]: DETAILS } });
  else expect(records.photoFiles.one).toBeUndefined();
});

for (const records of [true, false]) test(records ? 'a join does not delete details that nobody saw' : 'a join takes the details along when only the list of them was refused', async ({ page }) => {
  const { server, records: stored } = await openCloudApp(page, { data: kept() });
  await reopenWithout(page, server, { records });
  await join(page, 'two', 'one');
  expect(stored.photos.one).toBeUndefined();
  expect(stored.photos.two.mergedIds).toEqual(['one']);
  expect(stored.photoFiles).toEqual(records ? { one: { scans: { [SCAN]: DETAILS } } } : { two: { scans: { [SCAN]: DETAILS }, ...by } });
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
  server.refuse = body => body.includes('/photoFiles/');
  await expect(add(page, photo('new', { fileDetails: { 'new-legacy-v1': DETAILS } }))).rejects.toThrow();
  expect(records.photos.new).toBeUndefined();
  await add(page, photo('plain'));
  expect(records.photos.plain).toBeDefined(); // nothing else is refused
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
  expect(records.photos.one.originalRevision).not.toBe('legacy-v1');
  expect(turned.fileDetails).toEqual({ [records.photos.one.originalRevision]: DETAILS });
  expect(records.photos.one).not.toHaveProperty('fileDetails');
});

test('the details go with a deleted photo, also when it was joined into another one', async ({ page }) => {
  const data = kept();
  data['demo-roles'].photoFiles.two = { scans: { 'two-legacy-v1': { fileName: 'two.png' } } };
  const { records } = await openCloudApp(page, { data });
  await join(page, 'two', 'one');
  expect(records.photos.one).toBeUndefined();
  expect(records.photoFiles).toEqual({ two: { scans: { 'two-legacy-v1': { fileName: 'two.png' }, [SCAN]: DETAILS }, ...by } });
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
  const { originalRevision: scan } = await add(page, photo('one', { fileDetails: { [SCAN]: DETAILS } }));
  await read(page);
  await save(page, { scan, details: { back: 'To Eva' } });
  await page.reload();
  await expect(page.locator('.rk-gallery img')).toHaveCount(1);
  const shown = await read(page), details = { ...DETAILS, back: 'To Eva' };
  expect(shown.fileDetails).toEqual({ [scan]: details });
  expect(await page.evaluate(async photo => (await import('/utils/fileDetails.ts')).detailsOfShownScan(photo), shown)).toEqual(details);
  expect(await unavailable(page)).toBe(false);
});

test('without a connection only the details are not saved; everything else waits on the device', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await read(page);
  server.online = false;
  const { failure, shown } = await page.evaluate(async scan => {
    const { storageService } = await import('/services/storageService.ts'), { known } = window;
    const typed = { ...known, description: 'Orchard', fileDetails: { [scan]: { ...known.fileDetails[scan], back: 'Unsaved' } } };
    const failure = await storageService.savePhoto(typed, known).then(() => null, error => error);
    // The next edit is not held up; the details are tried again with it.
    const next = await storageService.savePhoto({ ...typed, location: 'Nitra' }, typed, failure.photo).then(() => null, error => error);
    window.typed = { ...typed, location: 'Nitra' }; window.saved = next.photo;
    return { failure: failure.constructor.name, shown: next.photo };
  }, SCAN);
  expect(failure).toBe('DetailsNotSaved');
  expect(shown).toMatchObject({ description: 'Orchard', location: 'Nitra', fileDetails: { [SCAN]: DETAILS } });
  // An edit of other fields alone has nothing to report: it waits, as always without a connection.
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); window.later = storageService.savePhoto({ ...window.saved, dateOfPhoto: '1975' }, window.saved).then(photo => photo.dateOfPhoto, error => error.message); });
  server.online = true;
  await setOnline(page, false); await setOnline(page, true); // tries at once
  await expect.poll(() => records.photos.one).toMatchObject({ description: 'Orchard', location: 'Nitra', dateOfPhoto: '1975' });
  expect(await page.evaluate(() => window.later)).toBe('1975');
  expect(records.photoFiles.one.scans).toEqual({ [SCAN]: DETAILS });
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); await storageService.savePhoto(window.typed, window.typed, window.saved); });
  expect(records.photoFiles.one.scans).toEqual({ [SCAN]: { ...DETAILS, back: 'Unsaved' } });
});

test('an edit of nothing but the details fails without a connection, and changes nothing', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await read(page);
  server.online = false;
  await expect(save(page, { scan: SCAN, details: { back: 'Unsaved' } })).rejects.toThrow();
  server.online = true;
  await save(page, { scan: SCAN, details: { path: 'c/b.tif' } });
  expect(records.photoFiles.one.scans).toEqual({ [SCAN]: { ...DETAILS, path: 'c/b.tif' } });
});

test('the copy on this device has the details that were just saved, and those of a turned scan', async ({ page }) => {
  const { records } = await openCloudApp(page, { role: 'editor', data: kept() });
  await read(page);
  const offline = async () => {
    await page.waitForTimeout(700);
    await setOnline(page, false);
    const photo = await page.evaluate(async () => { const { originalRevision, fileDetails } = (await (await import('/services/storageService.ts')).storageService.loadPhotos()).find(({ id }) => id === 'one'); return { originalRevision, fileDetails }; });
    await setOnline(page, true);
    return photo;
  };
  await save(page, { scan: SCAN, details: { back: 'To Eva' } });
  expect((await offline()).fileDetails).toEqual({ [SCAN]: { ...DETAILS, back: 'To Eva' } });
  await read(page);
  await page.evaluate(async () => { await (await import('/services/storageService.ts')).storageService.rotatePhoto(window.known, 1); });
  const { originalRevision } = records.photos.one;
  expect(await offline()).toEqual({ originalRevision, fileDetails: { [originalRevision]: { ...DETAILS, back: 'To Eva' } } });
});
