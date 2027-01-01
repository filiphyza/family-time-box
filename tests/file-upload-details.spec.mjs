import { test, expect } from '@playwright/test';
import UTIF from 'utif2';
import { ascii, tiff } from './metadata-files.mjs';
import { fakeWorkers, stored } from './suggestion-fixtures.mjs';

const TITLE = 40091, COMMENT = 40092, KEYWORDS = 40094;
for (const tag of [TITLE, COMMENT, KEYWORDS]) UTIF._types.basic.rest[tag] = 1;
/** A TIFF that can be opened, with these texts of Windows. */
const scan = (texts = {}) => Buffer.from(UTIF.encodeImage(new Uint8Array(600 * 400 * 4).fill(255), 600, 400,
  Object.fromEntries(Object.entries(texts).map(([tag, text]) => [`t${tag}`, Array.from(Buffer.from(`${text}\0`, 'utf16le'))]))));
const LAKE = { [TITLE]: 'Pri jazere', [COMMENT]: 'cca 1990', [KEYWORDS]: 'Miesto: Vzorovo;leto' };
const EVA = { [KEYWORDS]: 'Osoba: Eva Vzorová' };

const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const fromFile = place => place.getByLabel('From the file', { exact: true });
const suggested = value => ({ value, sourcePhotoIds: [], suggestedBy: 'file' });

/** An archive with one photo, which looks like every other one and shows Anna. */
async function open(page, { mode = 'manual', faces = 0, namesake = false } = {}) {
  await fakeWorkers(page, faces);
  await page.goto('/');
  await page.evaluate(async ({ mode, namesake }) => {
    const { storageService } = await import('/services/storageService.ts');
    localStorage.setItem('ancestry-lens-recognition-paused', 'false');
    localStorage.setItem('ancestry-lens-similarity-paused', 'false');
    storageService.saveSettings({ language: 'en', storageType: 'local', suggestionMode: mode });
    const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 400;
    await storageService.savePhoto({ id: 'reference', originalUrl: canvas.toDataURL(), fileName: 'reference.png', uploadDate: 1, description: 'Reference', people: ['Anna'], tags: [],
      faceTags: [{ id: 'anna-tag', name: 'Anna', personId: 'anna', x: 20, y: 35 }], dateOfPhoto: '1970-06', location: 'Family garden', isRestoring: false });
    await storageService.saveFamilyTree({ rootId: 'anna', families: [], people: [{ id: 'anna', name: 'Anna' }, { id: 'eva', name: 'Eva Vzorová' }, ...(namesake ? [{ id: 'eva-2', name: 'Eva Vzorová' }] : [])] });
  }, { mode, namesake });
  await page.reload();
  await expect(page.getByRole('img', { name: 'Reference', exact: true })).toBeVisible();
}
const uploaded = async page => (await stored(page)).find(({ id }) => id !== 'reference');
async function upload(page, buffer, name = 'scan.tif', mimeType = 'image/tiff') {
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({ name, mimeType, buffer });
  await expect(page.getByRole('status')).toContainText('Import finished');
  return uploaded(page);
}
/** Once the jobs and everything that follows from them are done. */
async function settled(page) {
  await expect.poll(async () => {
    const { faceRecognition, similarityIndex, autoSuggestions = {} } = await uploaded(page);
    return Boolean(faceRecognition && similarityIndex) && !Object.values(autoSuggestions).includes(true);
  }).toBe(true);
  return uploaded(page);
}
/** What the app finds for the scan that is shown, after the archive was read again. */
const shownDetails = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts'), { detailsOfShownScan } = await import('/utils/fileDetails.ts');
  return detailsOfShownScan((await storageService.loadPhotos()).find(photo => photo.id === id));
}, id);

for (const mode of ['manual', 'automatic']) {
  test(`${mode}: the file gives an unsure date and suggestions, which are reviewed like others`, async ({ page }) => {
    await open(page, { mode });
    const photo = await upload(page, scan(LAKE));
    expect(photo).toMatchObject({ fileName: 'scan.jpg', dateOfPhoto: '1990', unconfirmed: { date: true }, location: 'Vzorovo', description: 'Pri jazere' });
    expect(photo.aiMetadata).toEqual({ location: suggested('Vzorovo'), description: suggested('Pri jazere') });
    // The app's own suggestions, from the photo that looks the same, change nothing of it.
    expect(await settled(page)).toMatchObject({ dateOfPhoto: '1990', location: 'Vzorovo', aiMetadata: photo.aiMetadata });
    await page.reload();
    expect(await shownDetails(page, photo.id)).toEqual({ fileName: 'scan.tif', title: 'Pri jazere', comment: 'cca 1990', keywords: ['Miesto: Vzorovo', 'leto'] });

    // The mark fits on a narrow print.
    await page.setViewportSize({ width: 390, height: 844 });
    const mark = await fromFile(page.locator('.rk-badges')).boundingBox(), print = await page.locator('.rk-frame').first().boundingBox();
    expect(mark.x).toBeGreaterThan(print.x);
    expect(mark.width).toBeLessThan(40);
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.getByRole('button', { name: /^Review/ }).click();
    const review = editor(page).getByRole('region', { name: 'Review', exact: true });
    await expect(review.getByRole('listitem')).toHaveCount(3);
    await expect(fromFile(review)).toHaveCount(2);
    await expect(review.getByLabel('AI suggested', { exact: true })).toHaveCount(0);
    await review.getByRole('button', { name: 'Confirm: Location, Vzorovo', exact: true }).click();
    await expect(fromFile(review)).toHaveCount(1);
    const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
    await expect(editor(page)).not.toContainText('Suggested by');
    await description.fill(''); await description.blur();
    await expect(fromFile(editor(page))).toHaveCount(0);
    await expect.poll(() => uploaded(page)).toMatchObject({ location: 'Vzorovo', description: '', dateOfPhoto: '1990', unconfirmed: { date: true }, aiMetadata: {} });
  });

  test(`${mode}: the one name in the file is suggested for the one face, once`, async ({ page }) => {
    await open(page, { mode, faces: 1 });
    const { id } = await upload(page, scan(EVA));
    // To the app the face looks like Anna.
    const named = await settled(page);
    expect(named.faceTags).toEqual([{ id: expect.any(String), name: 'Eva Vzorová', personId: 'eva', x: 20, y: 35, aiSuggested: true, aiAddedPerson: true, suggestedBy: 'file' }]);
    expect(named.people).toEqual(['Eva Vzorová']);
    expect(named.autoSuggestions.file).toBe(false);
    await page.reload();
    await page.locator(`.rk-tile[href*="${id}"]`).click();
    await expect(editor(page).getByRole('button', { name: 'Confirm name: Eva Vzorová (? - ?)', exact: true })).toHaveCount(1);
    await expect(fromFile(editor(page)).first()).toBeVisible();
    await editor(page).getByRole('button', { name: /^Remove face tag/ }).first().click();
    await expect.poll(async () => (await uploaded(page)).faceTags).toEqual([]);
    await page.reload();
    await expect(editor(page)).toBeVisible();
    await page.waitForTimeout(1500); // longer than the suggestions take
    expect(await uploaded(page)).toMatchObject({ faceTags: [], people: [], autoSuggestions: { file: false } });
  });
}

test('the suggested name stays once it is confirmed', async ({ page }) => {
  await open(page, { faces: 1 });
  const { id } = await upload(page, scan(EVA));
  await settled(page);
  await page.locator(`.rk-tile[href*="${id}"]`).click();
  await editor(page).getByRole('button', { name: 'Confirm name: Eva Vzorová (? - ?)', exact: true }).click();
  const confirmed = [{ id: expect.any(String), name: 'Eva Vzorová', personId: 'eva', x: 20, y: 35 }];
  await expect.poll(async () => (await uploaded(page)).faceTags).toEqual(confirmed);
  await expect(fromFile(editor(page))).toHaveCount(0);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await page.waitForTimeout(1500); // longer than the suggestions take
  expect(await uploaded(page)).toMatchObject({ faceTags: confirmed, people: ['Eva Vzorová'], autoSuggestions: { file: false } });
});

test('the name is suggested later when the code for it could not be loaded', async ({ page }) => {
  await open(page, { faces: 1 });
  const warnings = [], code = '**/utils/automaticPhotoSuggestions.ts*';
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('utomatic photo suggestions')) warnings.push(message.text()); });
  await page.route(code, route => route.abort());
  await upload(page, scan(EVA));
  await expect.poll(() => warnings.length).toBe(1);
  expect(warnings[0]).toContain('Automatic photo suggestions could not be made. They will be tried again.');
  expect(await uploaded(page)).toMatchObject({ faceTags: [], autoSuggestions: { file: true } });
  await page.unroute(code);
  await expect.poll(async () => (await uploaded(page)).faceTags.map(({ name }) => name), { timeout: 15000 }).toEqual(['Eva Vzorová']);
});

test('a name that still waits for its face survives a turn of the photo', async ({ page }) => {
  await open(page, { faces: 1 });
  const pause = async paused => { await page.evaluate(paused => localStorage.setItem('ancestry-lens-recognition-paused', String(paused)), paused); await page.reload(); };
  await pause(true); // no face is known yet
  const { id, originalRevision } = await upload(page, scan(EVA));
  await page.locator(`.rk-tile[href*="${id}"]`).click();
  await editor(page).getByRole('group', { name: 'Rotate', exact: true }).getByRole('button', { name: '90° right', exact: true }).click();
  await expect.poll(async () => (await uploaded(page)).originalRevision).not.toBe(originalRevision);
  const turned = await uploaded(page);
  expect(turned).toMatchObject({ faceTags: [], autoSuggestions: { file: true } });
  expect(turned.fileDetails).toEqual({ [turned.originalRevision]: { fileName: 'scan.tif', keywords: ['Osoba: Eva Vzorová'] } });
  await pause(false);
  await expect.poll(async () => (await uploaded(page)).faceTags, { timeout: 15000 }).toMatchObject([{ name: 'Eva Vzorová', suggestedBy: 'file' }]);
});

test('while the details are missing, the faces wait with the name', async ({ page }) => {
  await open(page, { mode: 'automatic', faces: 1 });
  const put = fields => page.evaluate(async fields => {
    const { storageService } = await import('/services/storageService.ts'), photos = await storageService.loadPhotos();
    const known = photos.find(({ id }) => id === 'late') ?? { ...photos[0], id: 'late', people: [], faceTags: [], dateOfPhoto: '', location: '', description: 'Late', autoSuggestions: { faces: true, metadata: true, file: true } };
    await storageService.savePhoto({ ...known, ...fields });
  }, fields);
  await put({});
  await page.reload();
  await expect.poll(async () => (await uploaded(page)).autoSuggestions).toEqual({ faces: true, metadata: false, file: true });
  await page.waitForTimeout(1500); // longer than the suggestions take
  expect((await uploaded(page)).faceTags).toEqual([]);
  await put({ fileDetails: { [(await uploaded(page)).originalRevision]: { fileName: 'late.tif', keywords: ['Osoba: Eva Vzorová'] } } });
  await page.reload();
  expect((await settled(page)).faceTags).toMatchObject([{ name: 'Eva Vzorová', suggestedBy: 'file' }]);
});

for (const [what, options, texts] of [
  ['two faces', { faces: 2 }, EVA], ['no face', { faces: 0 }, EVA], ['two people of that name', { faces: 1, namesake: true }, EVA], ['someone who is not in the tree', { faces: 1 }, { [KEYWORDS]: 'Osoba: Jana Vzorová' }],
]) test(`${what}: no name is suggested, and it stays that way`, async ({ page }) => {
  await open(page, options);
  expect((await upload(page, scan(texts))).autoSuggestions).toEqual({ faces: false, metadata: false, file: true });
  expect(await settled(page)).toMatchObject({ faceTags: [], people: [], autoSuggestions: { file: false } });
});

test('an unsure name is shown with its mark in the suggestion and in the review, and is unsure when it was confirmed, like a place', async ({ page }) => {
  await open(page, { faces: 1 });
  await upload(page, scan({ [KEYWORDS]: 'Osoba: Eva Vzorová?' }));
  const photo = await settled(page);
  expect(photo).toMatchObject({ people: ['Eva Vzorová'], faceTags: [{ name: 'Eva Vzorová', suggestedBy: 'file' }], unconfirmed: { people: [{ name: 'Eva Vzorová', personId: 'eva' }] } });
  // Known at once, not only after the page was loaded again.
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('a[href*="photo="]').length)).toBeGreaterThan(0);
  await page.locator(`a[href*="photo=${photo.id}"]`).first().click();
  await expect(editor(page).getByRole('button', { name: /^Confirm as unsure: Eva Vzorová/ })).toBeVisible();
  await page.goto(`/?photo=${photo.id}&edit`);
  const confirm = editor(page).getByRole('button', { name: /^Confirm as unsure: Eva Vzorová/ });
  await expect(confirm.locator('xpath=..').getByRole('note', { name: 'Unconfirmed', exact: true })).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: /^Review \(\d+\)$/ }).click();
  const review = editor(page).getByRole('region', { name: 'Review', exact: true });
  await expect(review.getByRole('listitem').filter({ hasText: 'Eva Vzorová' }).getByRole('note', { name: 'Unconfirmed', exact: true })).toBeVisible();
  await page.goto(`/?photo=${photo.id}&edit`);
  await confirm.click();
  await expect.poll(async () => { const { faceTags: [{ aiSuggested }], unconfirmed } = await uploaded(page); return [Boolean(aiSuggested), unconfirmed.people]; }).toEqual([false, [{ name: 'Eva Vzorová', personId: 'eva' }]]);
  await editor(page).getByRole('button', { name: /^Unconfirmed: Eva Vzorová/, pressed: true }).click();
  await expect.poll(async () => (await uploaded(page)).unconfirmed.people).toEqual([]);
});

test('two names in the file wait for nothing', async ({ page }) => {
  await open(page, { faces: 1 });
  expect(await upload(page, scan({ [KEYWORDS]: 'Osoba: Eva Vzorová;Osoba: Anna' }))).not.toHaveProperty('autoSuggestions');
  expect((await settled(page)).faceTags).toEqual([]);
});

test('the date of a camera is only suggested, and is read before a picture is stored', async ({ page }) => {
  await open(page);
  const plain = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 40; return canvas.toDataURL('image/jpeg').split(',')[1]; }), 'base64');
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff({ main: { 0x010f: ascii('Vzor') }, exif: { 0x9003: ascii('1998:07:12 10:20:30') } })]), length = Buffer.alloc(2);
  length.writeUInt16BE(exif.length + 2);
  const photo = await upload(page, Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, exif, plain.subarray(2)]), 'camera.jpg', 'image/jpeg');
  expect(photo).toMatchObject({ dateOfPhoto: '1998-07-12', aiMetadata: { dateOfPhoto: suggested('1998-07-12') } });
  expect(photo).not.toHaveProperty('unconfirmed');
  expect(await shownDetails(page, photo.id)).toMatchObject({ fileName: 'camera.jpg', camera: { make: 'Vzor' } });
});

test('a file without readable texts, or without the reader, is uploaded as before', async ({ page }) => {
  await open(page);
  const png = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 40; return canvas.toDataURL().split(',')[1]; }), 'base64');
  const plain = await upload(page, png, 'plain.png', 'image/png');
  expect(plain).toMatchObject({ dateOfPhoto: '', description: '' });
  for (const field of ['aiMetadata', 'unconfirmed', 'location', 'autoSuggestions']) expect(plain).not.toHaveProperty(field);

  await page.route('**/utils/fileMetadata.ts*', route => route.abort());
  await page.goto('/');
  await upload(page, scan({ [COMMENT]: 'jún 1994 rodina' }));
  const photo = (await stored(page)).find(({ fileName }) => fileName === 'scan.jpg');
  expect(photo).toMatchObject({ dateOfPhoto: '1994-06', description: '' });
  for (const field of ['aiMetadata', 'fileDetails', 'autoSuggestions']) expect(photo).not.toHaveProperty(field);
});

test('another scan of a photo brings its own details, and changes nothing the family wrote', async ({ page }) => {
  await open(page);
  const before = (await stored(page))[0];
  await page.getByRole('img', { name: 'Reference', exact: true }).click();
  page.on('dialog', dialog => dialog.accept());
  await editor(page).locator('input[type=file]').setInputFiles({ name: 'better.tif', mimeType: 'image/tiff', buffer: scan({ ...LAKE, [KEYWORDS]: 'Miesto: Vzorovo;Osoba: Eva Vzorová' }) });
  await editor(page).getByRole('button', { name: 'Keep the positions', exact: true }).click(); // the two pictures have nothing in common
  await expect.poll(async () => (await stored(page))[0].otherScans?.length).toBe(1);
  await expect.poll(async () => (await stored(page))[0].fileDetails).toBeTruthy();
  const after = (await stored(page))[0];
  expect(after.fileDetails).toEqual({ [after.originalRevision]: { fileName: 'better.tif', title: 'Pri jazere', comment: 'cca 1990', keywords: ['Miesto: Vzorovo', 'Osoba: Eva Vzorová'] } });
  for (const field of ['dateOfPhoto', 'location', 'description', 'people', 'unconfirmed', 'aiMetadata', 'autoSuggestions']) expect(after[field]).toEqual(before[field]);
});

test('a page of a document is not asked for details', async ({ page }) => {
  await open(page);
  const reader = [];
  page.on('request', request => { if (request.url().includes('/utils/fileMetadata.ts')) reader.push(request.url()); });
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.getByRole('button', { name: 'Add document', exact: true }).first().click();
  const png = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 40; return canvas.toDataURL().split(',')[1]; }), 'base64');
  await page.locator('input[type=file]').setInputFiles([{ name: 'letter.tif', mimeType: 'image/tiff', buffer: scan(LAKE) }, { name: 'letter.png', mimeType: 'image/png', buffer: png }]);
  await expect(page.getByRole('dialog', { name: 'Document details', exact: true }).getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(2);
  expect(reader).toEqual([]);
  const [document] = await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.loadDocuments());
  expect(document).toMatchObject({ location: '', description: '' });
  expect(JSON.stringify(document)).not.toContain('Pri jazere');
});
