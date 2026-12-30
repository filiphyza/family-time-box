import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo as cloudPhoto } from './cloud-app.mjs';
import { PART, paintPhoto, savePainted } from './painted-photos.mjs';

const SCAN = 'one-legacy-v1', LONG_PATH = `Rodinný archív\\1975\\${'velmi-dlhy-nazov-priecinka-bez-medzier_'.repeat(6)}img100.tif`;
const FULL = {
  fileName: 'img100.tif', path: 'Archív\\1975\\img100.tif', originalScan: 'img100', printSize: '9 × 13 cm', printSizeCalculated: true, title: 'Pri jazere', comment: 'Na člnkoch 1975', commentSource: 'ImageDescription', subject: 'Leto',
  keywords: ['leto', 'Osoba: Eva Vzorová', 'Osoba: Ján Vzor'], author: 'Oskar Vzor', taken: '1975-07-12T14:05:09', camera: { make: 'Vzor', model: 'V1' }, gps: { latitude: 48.123456, longitude: 17.5 }, byClaude: true, back: 'Pre Evu',
};
const seed = async (page, details, { language = 'en', people = [{ id: 'eva', name: 'Eva Vzorová' }, { id: 'anna', name: 'Anna Vzorová' }], ...fields } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ details, scan, language, people, fields }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 300 });
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    const add = (id, more) => storageService.savePhoto({ id, fileName: `${id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1, description: id, dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, ...more });
    await add('one', { ...(details ? { fileDetails: { [scan]: details } } : {}), ...fields });
    await add('two');
    await storageService.saveFamilyTree({ rootId: people[0].id, families: [], people });
  }, { details, scan: SCAN, language, people, fields });
  await page.goto('/?photo=one&edit');
  await fold(page).waitFor();
};
const editor = page => page.getByRole('dialog', { name: /^(Photo Details|Detaily fotografie|Detail)/ }).first();
const fold = page => page.getByRole('button', { name: /^(File details|Údaje zo súboru)$/ });
const panel = page => fold(page).locator('xpath=following-sibling::div');
const box = (page, name) => panel(page).getByRole('textbox', { name, exact: true });
const row = (page, name) => panel(page).locator('dl > div').filter({ has: page.locator('dt').getByText(name, { exact: true }) }).locator('dd');
const labels = page => panel(page).locator('dt').allTextContents();
const stored = page => page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadPhotos()).find(({ id }) => id === 'one'));
const details = async page => Object.values((await stored(page)).fileDetails ?? {})[0];
const EMPTY = ['File', 'Path on disk', 'Original scan', 'Print size', 'Text on the back'];

test('closed at first, and opened and closed with Enter', async ({ page }) => {
  await seed(page, FULL);
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(panel(page)).toBeHidden();
  await expect(fold(page)).toHaveAttribute('aria-controls', await panel(page).getAttribute('id'));
  await fold(page).focus();
  await page.keyboard.press('Enter');
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(box(page, 'Path on disk')).toBeFocused();
  await fold(page).press('Enter');
  await expect(panel(page)).toBeHidden();
});

test('everything the file says is there in order, only four fields can be changed', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  expect(await labels(page)).toEqual(['File', 'Path on disk', 'Original scan', 'Print size', 'Title', 'Comment', 'Subject', 'Keywords', 'Author', 'Taken', 'Camera', 'GPS position', 'Text on the back']);
  for (const [name, text] of [['File', 'img100.tif'], ['Subject', 'Leto'], ['Keywords', 'leto; Osoba: Eva Vzorová; Osoba: Ján Vzor'], ['Author', 'Oskar Vzor'], ['Taken', 'July 12, 1975, 14:05'], ['Camera', 'Vzor V1'], ['GPS position', '48.12346, 17.50000']]) await expect(row(page, name)).toHaveText(text);
  await expect(row(page, 'Title')).toContainText('Pri jazere');
  await expect(row(page, 'Comment')).toContainText('Na člnkoch 1975');
  for (const name of ['Title', 'Comment']) await expect(row(page, name).getByText('added by Claude', { exact: true })).toBeVisible();
  await expect(panel(page).getByRole('textbox')).toHaveCount(4);
  await expect(panel(page)).toContainText('about 9 × 13 cm');
  await expect(box(page, 'Print size')).toHaveAccessibleDescription(/^about 9 × 13 cm/);
});

test('empty fields are left out, and a comment that only repeats the title is shown once', async ({ page }) => {
  await seed(page, { fileName: 'img100.tif', title: 'Pri jazere', comment: 'Pri jazere ', printSize: '9 × 13 cm' });
  await fold(page).click();
  expect(await labels(page)).toEqual(['File', 'Path on disk', 'Original scan', 'Print size', 'Title', 'Text on the back']);
  await expect(panel(page)).not.toContainText(/Claude|about/);
});

test('a photo without details offers the fields that can be entered', async ({ page }) => {
  await seed(page);
  await fold(page).click();
  expect(await labels(page)).toEqual(EMPTY);
  await expect(row(page, 'File')).toHaveText('one.png'); // only shown, not stored
  await box(page, 'Text on the back').fill('Pre Evu');
  await box(page, 'Original scan').focus();
  await expect.poll(() => details(page)).toEqual({ back: 'Pre Evu' });
});

test('a text is saved when its field is left, and Escape undoes it', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  const back = box(page, 'Text on the back');
  await back.fill('Pre Evu a Jána');
  await page.waitForTimeout(500);
  expect((await details(page)).back).toBe('Pre Evu');
  await back.press('Tab');
  await expect.poll(async () => (await details(page)).back).toBe('Pre Evu a Jána');

  await back.fill('Omyl');
  await back.press('Escape');
  await expect(back).toHaveValue('Pre Evu a Jána');
  await expect(back).toBeFocused();
  await back.press('Tab');
  await page.waitForTimeout(500);
  expect((await details(page)).back).toBe('Pre Evu a Jána');

  await back.press('Escape'); // nothing to undo any more
  await expect(editor(page)).toHaveCount(0);
});

test('closing the photo from the field saves its text, too', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  await box(page, 'Original scan').fill('img200');
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(async () => (await details(page)).originalScan).toBe('img200');
});

test('Escape also undoes a text that was saved while it was still typed', async ({ page }) => {
  await page.clock.install();
  await seed(page, FULL);
  await fold(page).click();
  const back = box(page, 'Text on the back');
  await back.fill('Omyl');
  await page.clock.runFor(61_000);
  await expect.poll(async () => (await details(page)).back).toBe('Omyl');
  await back.press('Escape');
  await expect(back).toHaveValue('Pre Evu');
  await back.press('Tab');
  await expect.poll(async () => (await details(page)).back).toBe('Pre Evu');
});

test('an emptied field goes, and an entered print size is not a calculated one any more', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  await box(page, 'Original scan').fill('');
  await box(page, 'Print size').fill('10 × 15 cm');
  await box(page, 'Print size').blur();
  const { originalScan, printSizeCalculated, ...others } = FULL;
  await expect.poll(() => details(page)).toEqual({ ...others, printSize: '10 × 15 cm' });
  await expect(panel(page)).not.toContainText('about');
});

test('a text that could not be saved stays, with the error of the editor', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService;
    storageService.savePhoto = async () => { throw new Error('Test failure'); };
    window.repair = () => { storageService.savePhoto = savePhoto; };
  });
  const back = box(page, 'Text on the back'), alert = editor(page).getByRole('alert').filter({ hasText: 'Changes could not be saved' });
  await back.fill('Pre Annu');
  await back.blur();
  await expect(alert).toBeVisible();
  await expect(back).toHaveValue('Pre Annu');
  await page.evaluate(() => window.repair());
  await back.fill('Pre Annu 1975');
  await back.blur();
  await expect.poll(async () => (await details(page)).back).toBe('Pre Annu 1975');
  await expect(alert).toHaveCount(0);
});

test('names that are not on the photo can be added, by keyboard one after the other', async ({ page }) => {
  await seed(page, FULL);
  await fold(page).click();
  const names = panel(page).getByRole('list', { name: 'Names in the file that are not on the photo', exact: true });
  await expect(names.getByRole('listitem')).toHaveCount(2);
  await names.getByRole('button', { name: 'Add to photo: Eva Vzorová', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(names.getByRole('listitem')).toHaveCount(1);
  await expect.poll(async () => { const { people, personIds } = await stored(page); return { people, personIds }; }).toEqual({ people: ['Eva Vzorová'], personIds: ['eva'] }); // the one in the tree
  await expect(names.getByRole('button', { name: 'Add to photo: Ján Vzor', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(names).toHaveCount(0);
  await expect(fold(page)).toBeFocused();
  await expect.poll(async () => (await stored(page)).people).toEqual(['Eva Vzorová', 'Ján Vzor']);
});

const peopleOf = async page => { const { people, personIds = [] } = await stored(page); return { people, personIds }; };
const nameList = page => panel(page).getByRole('list', { name: 'Names in the file that are not on the photo', exact: true });
const listed = page => editor(page).getByRole('listbox', { name: 'People in this archive', exact: true });
const addEva = page => nameList(page).getByRole('button', { name: /^Add to photo: Eva Vzorová/ }).click();
for (const keyword of ['Osoba: Eva Vzorová', 'Osoba: eva vzorová (1950)']) test(`${keyword}: the only one of that name in the tree is added`, async ({ page }) => {
  await seed(page, { keywords: [keyword] }, { people: [{ id: 'eva', name: 'Eva Vzorová', birthDate: '1950' }] });
  await fold(page).click();
  await nameList(page).getByRole('button').click();
  await expect.poll(() => peopleOf(page)).toEqual({ people: ['Eva Vzorová'], personIds: ['eva'] });
  await expect(nameList(page)).toHaveCount(0);
});

test('a name that several people in the tree have is chosen in the person picker', async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová (1950)'] }, { people: [{ id: 'eva', name: 'Eva Vzorová', birthDate: '1920' }, { id: 'eva-2', name: 'Eva Vzorová', birthDate: '1950' }, { id: 'anna', name: 'Anna Vzorová' }] });
  await fold(page).click();
  await addEva(page);
  const picker = editor(page).getByRole('combobox', { name: 'Person name', exact: true });
  await expect(picker).toBeFocused();
  await expect(picker).toHaveValue('Eva Vzorová');
  await expect(listed(page).getByRole('option')).toHaveCount(2);
  expect(await peopleOf(page)).toEqual({ people: [], personIds: [] });
  await expect(nameList(page).getByRole('listitem')).toHaveCount(1);
  // Closed and asked for once more, it opens again.
  await page.keyboard.press('Escape');
  await expect(listed(page).getByRole('option')).toHaveCount(0);
  await addEva(page);
  await listed(page).getByRole('option', { name: /1950/ }).click();
  await expect.poll(() => peopleOf(page)).toEqual({ people: ['Eva Vzorová'], personIds: ['eva-2'] });
  await expect(nameList(page)).toHaveCount(0);
});

test('a name that nobody in the tree has is added without its years', async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová (1950)'] }, { people: [{ id: 'anna', name: 'Anna Vzorová' }] });
  await fold(page).click();
  await addEva(page);
  await expect.poll(() => peopleOf(page)).toEqual({ people: ['Eva Vzorová'], personIds: [] });
  await expect(nameList(page)).toHaveCount(0);
});

test('search finds the texts of all scans that the photo has', async ({ page }) => {
  await seed(page, { fileName: 'img100.tif' }, { otherScans: [{ id: 'scan-2', originalUrl: 'data:,', fileName: 'two.png' }] });
  await page.evaluate(async scan => {
    const { storageService } = await import('/services/storageService.ts'), known = (await storageService.loadPhotos()).find(({ id }) => id === 'one');
    await storageService.adapter.savePhoto({ ...known, fileDetails: { [scan]: { fileName: 'img100.tif' }, 'scan-2': { back: 'Pre krstnú mamu' }, gone: { back: 'Zahodený' } } });
  }, SCAN);
  await page.goto('/');
  const shown = () => page.locator('main img').evaluateAll(images => images.map(({ alt }) => alt).sort());
  await expect.poll(shown).toEqual(['one', 'two']);
  await page.getByPlaceholder('Search memories').fill('krstnu mamu');
  await expect.poll(shown).toEqual(['one']);
  await page.getByPlaceholder('Search memories').fill('zahodeny'); // of no scan any more
  await expect.poll(shown).toEqual([]);
});

/** Opens a photo with two scans, types a text for its back, and lets the page find out what `change` did to the photo meanwhile. */
const typeDuring = async (page, change) => {
  await page.goto('/');
  const [whole, part] = [await paintPhoto(page, { seed: 5 }), await paintPhoto(page, { seed: 5, size: 700, part: PART })];
  await savePainted(page, [{ id: 'one', fileName: 'one.png', originalUrl: whole.url, uploadDate: 1, description: 'one', otherScans: [{ id: 'scan-2', originalUrl: part.url, fileName: 'two.png', width: 700, height: 415 }] }], {});
  await page.goto('/?page=photos&edit');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), refresh = storageService.refreshPhoto;
    const wait = new Promise(resolve => { window.answer = resolve; });
    storageService.refreshPhoto = async id => { await wait; return refresh.call(storageService, id); };
  });
  await page.getByRole('img', { name: 'one', exact: true }).first().click();
  const { originalRevision } = await stored(page);
  await fold(page).click();
  await box(page, 'Text on the back').pressSequentially('Pre Evu');
  await page.evaluate(async change => {
    const { storageService } = await import('/services/storageService.ts'), photo = (await storageService.loadPhotos()).find(({ id }) => id === 'one');
    if (change === 'turn') await storageService.rotatePhoto(photo, 1);
    else await storageService.showScan(storageService.archiveKey(), photo, 'scan-2', { similarity: 0.9, outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } });
    window.answer();
  }, change);
  await expect.poll(async () => (await stored(page)).originalRevision).not.toBe(originalRevision);
  return originalRevision;
};
test('a text typed while another scan comes to be shown is saved for its own scan', async ({ page }) => {
  const typedFor = await typeDuring(page, 'show');
  await expect.poll(async () => (await stored(page)).fileDetails).toEqual({ [typedFor]: { back: 'Pre Evu' } });
  await expect(row(page, 'File')).toHaveText('two.png');
  await expect(box(page, 'Text on the back')).toHaveValue('');
  await expect(editor(page).getByRole('alert')).toHaveCount(0);
});

test('a text typed for a picture that was turned meanwhile stays, with the error of the editor', async ({ page }) => {
  await typeDuring(page, 'turn');
  const alert = editor(page).getByRole('alert').filter({ hasText: 'Changes could not be saved' });
  await expect(alert).toContainText('Text on the back');
  await expect(alert).toContainText('Pre Evu');
  expect((await stored(page)).fileDetails).toBeUndefined();
  await box(page, 'Text on the back').fill('Pre Evu');
  await box(page, 'Text on the back').blur();
  await expect.poll(async () => Object.values((await stored(page)).fileDetails ?? {})).toEqual([{ back: 'Pre Evu' }]);
  await expect(alert).toHaveCount(0);
});

test('search finds what only the file says', async ({ page }) => {
  await seed(page, FULL);
  await page.goto('/');
  const shown = () => page.locator('main img').evaluateAll(images => images.map(({ alt }) => alt).sort());
  await expect.poll(shown).toEqual(['one', 'two']);
  for (const text of ['clnkoch', 'img100', 'Pre Evu', 'Oskar']) {
    await page.getByPlaceholder('Search memories').fill(text);
    await expect.poll(shown).toEqual(['one']);
  }
  await page.getByPlaceholder('Search memories').fill('ImageDescription'); // nothing a person can see
  await expect.poll(shown).toEqual([]);
});

for (const width of [1280, 375]) test(`a long path fits ${width} px in Slovak`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await seed(page, { ...FULL, path: LONG_PATH, fileName: `${'x'.repeat(120)}.tif` }, { language: 'sk' });
  await fold(page).click();
  await expect(box(page, 'Cesta na disku')).toHaveValue(LONG_PATH);
  await expect(panel(page)).toContainText('asi 9 × 13 cm');
  await expect(panel(page).getByText('doplnil Claude', { exact: true })).toHaveCount(2);
  await expect(panel(page).getByRole('button', { name: 'Pridať k fotke: Eva Vzorová', exact: true })).toBeVisible();
  expect(await panel(page).evaluate(element => [element, ...element.querySelectorAll('*')].filter(item => item.clientWidth && item.scrollWidth > item.clientWidth + 1).length)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('another scan that is shown brings its own details', async ({ page }) => {
  await page.goto('/');
  const [whole, part] = [await paintPhoto(page, { seed: 5 }), await paintPhoto(page, { seed: 5, size: 700, part: PART })];
  await savePainted(page, [{ id: 'one', fileName: 'one.png', originalUrl: whole.url, uploadDate: 1, description: 'one', otherScans: [{ id: 'scan-2', originalUrl: part.url, fileName: 'two.png', width: 700, height: 415 }],
    fileDetails: { [SCAN]: { fileName: 'img100.tif', back: 'Prvý' }, 'scan-2': { fileName: 'img200.tif', comment: 'Druhý sken' } } }], {});
  await page.goto('/?photo=one&edit');
  await fold(page).click();
  await expect(box(page, 'Text on the back')).toHaveValue('Prvý');
  const { originalRevision: firstScan } = await stored(page);
  await page.getByRole('button', { name: /^Show this one/ }).click();
  await expect(row(page, 'File')).toHaveText('img200.tif', { timeout: 15000 });
  await expect(row(page, 'Comment')).toHaveText('Druhý sken');
  await expect(box(page, 'Text on the back')).toHaveValue('');
  await box(page, 'Text on the back').fill('Druhý');
  await box(page, 'Text on the back').blur();
  await expect.poll(async () => (await stored(page)).fileDetails).toEqual({ [firstScan]: { fileName: 'img100.tif', back: 'Prvý' }, 'scan-2': { fileName: 'img200.tif', comment: 'Druhý sken', back: 'Druhý' } });
});

test.describe('in the cloud', () => {
  const data = () => JSON.parse(JSON.stringify(archive({ photos: { one: cloudPhoto('one', { description: 'Garden', notes: undefined }), two: cloudPhoto('two', { description: 'Lake', notes: undefined }) }, photoFiles: { one: { scans: { [SCAN]: FULL } } } })));
  const search = async (page, text) => { await page.getByRole('searchbox').first().fill(text); };

  test('an editor saves only the changed field', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: data() });
    await search(page, 'clnkoch');
    await expect(page.locator('.rk-title-meta')).toContainText('1 photo');
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect.poll(() => records.photoFiles.one.scans[SCAN]).toEqual({ ...FULL, back: 'Pre Annu' });
  });

  test('an entry that somebody made meanwhile keeps what it says', async ({ page }) => {
    const start = data();
    delete Object.values(start)[0].photoFiles.one;
    const { records } = await openCloudApp(page, { role: 'editor', data: start });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    const { back, ...others } = FULL;
    records.photoFiles.one = { scans: { [SCAN]: JSON.parse(JSON.stringify(others)) } };
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect.poll(() => records.photoFiles.one.scans[SCAN]).toEqual({ ...others, back: 'Pre Annu' });
  });

  test('a save that the rules refuse takes the text back and says so, as for every field', async ({ page }) => {
    const { server } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    server.denied = true;
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect(editor(page).getByRole('alert')).toContainText('You no longer have permission');
    await expect(box(page, 'Text on the back')).toHaveValue('Pre Evu');
  });

  test('texts typed before the page notices a turn on another device stay, with the error of the editor', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    Object.assign(records.photos.one, { originalRevision: 'turned', originalUrl: `${records.photos.one.originalUrl}&turned=1` });
    records.photoFiles.one = { scans: { turned: JSON.parse(JSON.stringify(FULL)) } };
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    const alert = editor(page).getByRole('alert').filter({ hasText: 'Text on the back' });
    await expect(alert).toContainText('Changes could not be saved');
    await expect(alert).toContainText('Pre Annu');
    expect(records.photoFiles.one.scans).toEqual({ turned: FULL });
    // The page knows the turned picture now, so everything can be saved again.
    await expect(box(page, 'Text on the back')).toHaveValue('Pre Evu');
    await box(page, 'Path on disk').fill('c/b.tif');
    await box(page, 'Path on disk').blur();
    await expect.poll(() => records.photoFiles.one.scans).toEqual({ turned: { ...FULL, path: 'c/b.tif' } });
    await expect(alert).toContainText('Pre Annu');
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect.poll(() => records.photoFiles.one.scans).toEqual({ turned: { ...FULL, path: 'c/b.tif', back: 'Pre Annu' } });
    await expect(alert).toHaveCount(0);
  });

  test('a relative has neither the section nor a hit', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: data() });
    await search(page, 'clnkoch');
    await expect(page.locator('.rk-gallery img')).toHaveCount(0);
    await search(page, 'Garden');
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await expect(fold(page)).toHaveCount(0);
  });

  test('details that could not be read are not offered for editing', async ({ page }) => {
    const { server } = await openCloudApp(page, { role: 'editor', data: data() });
    server.deniedLists.push('photoFiles');
    server.deniedRecords.push('photoFiles');
    await page.reload();
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await expect(panel(page)).toHaveText('The file details cannot be loaded now.');
    await expect(panel(page).getByRole('textbox')).toHaveCount(0);
  });
});
