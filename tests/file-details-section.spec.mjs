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
const EMPTY = ['File', 'Path on disk', 'Earlier scan number', 'Print size', 'Text on the back'];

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
  expect(await labels(page)).toEqual(['File', 'Path on disk', 'Earlier scan number', 'Print size', 'Title', 'Comment', 'Subject', 'Keywords', 'Author', 'Taken', 'Camera', 'GPS position', 'Text on the back']);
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
  expect(await labels(page)).toEqual(['File', 'Path on disk', 'Earlier scan number', 'Print size', 'Title', 'Text on the back']);
  await expect(panel(page)).not.toContainText(/Claude|about/);
});

test('a photo without details offers the fields that can be entered', async ({ page }) => {
  await seed(page);
  await fold(page).click();
  expect(await labels(page)).toEqual(EMPTY);
  await expect(row(page, 'File')).toHaveText('one.png'); // only shown, not stored
  await box(page, 'Text on the back').fill('Pre Evu');
  await box(page, 'Earlier scan number').focus();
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
  await box(page, 'Earlier scan number').fill('img200');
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
  await box(page, 'Earlier scan number').fill('');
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

const TWO_EVAS = { people: [{ id: 'eva', name: 'Eva Vzorová', birthDate: '1920' }, { id: 'eva-2', name: 'Eva Vzorová', birthDate: '1950' }, { id: 'anna', name: 'Anna Vzorová' }] };
const pickerOf = page => editor(page).getByRole('combobox', { name: 'Person name', exact: true });
for (const [how, close] of [['Escape', page => page.keyboard.press('Escape')], ['leaving it', page => fold(page).focus()]]) test(`the offered name goes when the picker is closed with ${how}, a typed one stays`, async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová'] }, TWO_EVAS);
  await fold(page).click();
  await addEva(page);
  await expect(pickerOf(page)).toHaveValue('Eva Vzorová');
  await close(page);
  await expect(pickerOf(page)).toHaveValue('');
  await expect(editor(page)).toBeVisible();
  await pickerOf(page).fill('Eva Vzorová'); // the same, but typed
  await close(page);
  await expect(pickerOf(page)).toHaveValue('Eva Vzorová');
});

test('a name being typed in the picker is there again after the offered one', async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová'] }, TWO_EVAS);
  await fold(page).click();
  await pickerOf(page).fill('Oskar');
  await addEva(page);
  await expect(pickerOf(page)).toHaveValue('Eva Vzorová');
  await page.keyboard.press('Escape');
  await expect(pickerOf(page)).toHaveValue('Oskar');
  await addEva(page);
  await listed(page).getByRole('option', { name: /1950/ }).click();
  await expect.poll(() => peopleOf(page)).toEqual({ people: ['Eva Vzorová'], personIds: ['eva-2'] });
  await expect(pickerOf(page)).toHaveValue('Oskar');
});

test('a name that nobody in the tree has is added without its years', async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová (1950)'] }, { people: [{ id: 'anna', name: 'Anna Vzorová' }] });
  await fold(page).click();
  await addEva(page);
  await expect.poll(() => peopleOf(page)).toEqual({ people: ['Eva Vzorová'], personIds: [] });
  await expect(nameList(page)).toHaveCount(0);
});

test('an unsure name keeps its question mark in the list, and is added without it, as unsure', async ({ page }) => {
  await seed(page, { keywords: ['Osoba: Eva Vzorová?', 'Osoba: Ján Vzor (?)'] }, { ...TWO_EVAS });
  await fold(page).click();
  await expect(nameList(page).getByRole('listitem')).toContainText(['Eva Vzorová?', 'Ján Vzor?']);
  await nameList(page).getByRole('button', { name: 'Add to photo: Ján Vzor?', exact: true }).click();
  await expect.poll(async () => { const { people, unconfirmed } = await stored(page); return { people, unconfirmed }; }).toEqual({ people: ['Ján Vzor'], unconfirmed: { people: [{ name: 'Ján Vzor' }] } });
  await addEva(page);
  await expect(pickerOf(page)).toHaveValue('Eva Vzorová');
  await listed(page).getByRole('option', { name: /1950/ }).click();
  await expect.poll(async () => (await stored(page)).unconfirmed.people).toEqual([{ name: 'Ján Vzor' }, { name: 'Eva Vzorová', personId: 'eva-2' }]);
  await expect(nameList(page)).toHaveCount(0);
});

test('a text on the back of another scan is shown while the shown scan has none', async ({ page }) => {
  const others = ['scan-2', 'scan-3', 'scan-4'].map(id => ({ id, originalUrl: 'data:,', fileName: `${id}.png`, width: 1, height: 1 }));
  await seed(page, { fileName: 'img100.tif' }, { otherScans: others });
  await page.evaluate(async scan => {
    const { storageService } = await import('/services/storageService.ts'), known = (await storageService.loadPhotos()).find(({ id }) => id === 'one');
    await storageService.adapter.savePhoto({ ...known, fileDetails: { [scan]: { fileName: 'img100.tif' }, 'scan-2': { back: 'Pre krstnú\nmamu' }, 'scan-3': { back: 'Pre krstnú\nmamu' }, 'scan-4': { back: 'Leto' }, 'scan-2~x': { back: 'Unseen' }, gone: { back: 'Gone' } } });
  }, SCAN);
  await page.goto('/?photo=one&edit');
  await fold(page).click();
  const other = row(page, 'Text on the back (another scan)');
  await expect(other).toHaveText(['Pre krstnú\nmamu', 'Leto']);
  await expect(other.getByRole('textbox')).toHaveCount(0);
  await expect(box(page, 'Text on the back')).toHaveValue('');
  await box(page, 'Text on the back').fill('Pre Evu');
  await box(page, 'Text on the back').blur();
  await expect(other).toHaveCount(0);
  expect((await stored(page)).fileDetails['scan-2'].back).toBe('Pre krstnú\nmamu');
});

test('a typed text has at most 8,000 letters, and a longer one that is stored is not cut', async ({ page }) => {
  const long = 'ž'.repeat(9000);
  await seed(page, { back: long, path: 'c/a.tif' });
  await fold(page).click();
  for (const name of ['Path on disk', 'Earlier scan number', 'Print size', 'Text on the back']) await expect(box(page, name)).toHaveAttribute('maxlength', '8000');
  await expect(box(page, 'Text on the back')).toHaveValue(long);
  await box(page, 'Text on the back').press('Control+End');
  await page.keyboard.type('a');
  await box(page, 'Text on the back').press('Backspace');
  await box(page, 'Text on the back').blur();
  await expect.poll(async () => (await details(page)).back).toBe(long.slice(1));
  expect((await details(page)).path).toBe('c/a.tif');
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

const openTwoScans = async page => {
  await page.goto('/');
  const [whole, part, other] = [await paintPhoto(page, { seed: 5 }), await paintPhoto(page, { seed: 5, size: 700, part: PART }), await paintPhoto(page, { seed: 9 })];
  await savePainted(page, [{ id: 'one', fileName: 'one.png', originalUrl: whole.url, uploadDate: 1, description: 'one', otherScans: [{ id: 'scan-2', originalUrl: part.url, fileName: 'two.png', width: 700, height: 415 }] }, { id: 'two', fileName: 'other.png', originalUrl: other.url, uploadDate: 1, description: 'two' }], {});
  await page.goto('/?page=photos&edit');
};
/** Types a text for the back of a photo with two scans, and lets the page find out what `change` did to the photo meanwhile. `meanwhile`: before it does. */
const typeDuring = async (page, change, meanwhile = async () => {}) => {
  await openTwoScans(page);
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
  }, change);
  await meanwhile();
  await page.evaluate(() => window.answer());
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

const GONE = 'The picture was changed meanwhile, so this text was not saved.';
const kept = page => editor(page).getByRole('list', { name: 'Texts that were not saved', exact: true }).locator(':scope > li');
const press = (item, name) => item.getByRole('button', { name, exact: true }).click();
const back = page => box(page, 'Text on the back');
const shownDetails = async page => { const { fileDetails = {}, originalRevision } = await stored(page); return fileDetails[originalRevision]; };
const asksBeforeReload = page => page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork());
const hide = page => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });

test('a text typed for a picture that was turned meanwhile is kept, has the focus, and can be used', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  await expect(kept(page)).toContainText(GONE);
  await expect(kept(page)).toContainText('Text on the back');
  await expect(kept(page)).toContainText('Pre Evu');
  await expect(editor(page)).not.toContainText('Changes could not be saved');
  expect((await stored(page)).fileDetails).toBeUndefined();
  await expect(kept(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeVisible();
  await press(kept(page), 'Use here');
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre Evu' });
  await expect(kept(page)).toHaveCount(0);
  await expect(back(page)).toHaveValue('Pre Evu');
  await expect(fold(page)).toBeFocused();
  expect(await asksBeforeReload(page)).toBe(false);
});

test('typing the text again does not take the kept one away, also when it is saved in between', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  await back(page).pressSequentially('Pre');
  await hide(page);
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre' });
  await expect(kept(page)).toContainText('Pre Evu');
  await back(page).pressSequentially(' Annu');
  await back(page).blur();
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre Annu' });
  await expect(kept(page)).toContainText('Pre Evu');
  await press(kept(page), 'Discard');
  await expect(kept(page)).toHaveCount(0);
  await expect(fold(page)).toBeFocused();
  expect(await shownDetails(page)).toEqual({ back: 'Pre Annu' });
});

test('several texts are kept, and each goes on its own', async ({ page }) => {
  await typeDuring(page, 'turn', async () => {
    await back(page).blur();
    await box(page, 'Path on disk').fill('c/b.tif');
  });
  await expect(kept(page)).toHaveCount(2);
  for (const text of ['Pre Evu', 'c/b.tif']) await expect(kept(page).filter({ hasText: text })).toHaveCount(1);
  await expect(kept(page).nth(1)).toBeFocused();
  await press(kept(page).filter({ hasText: 'Pre Evu' }), 'Use here');
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre Evu' });
  await expect(kept(page)).toHaveCount(1);
  await expect(kept(page).getByRole('button').first()).toBeFocused();
  await press(kept(page), 'Discard');
  await expect(kept(page)).toHaveCount(0);
  expect(await shownDetails(page)).toEqual({ back: 'Pre Evu' });
});

test('a longer text of which a part was saved by itself is kept once', async ({ page }) => {
  await typeDuring(page, 'turn', async () => { await hide(page); await back(page).pressSequentially(' a Annu'); });
  await expect(kept(page)).toContainText('Pre Evu a Annu');
  await expect(kept(page)).toHaveCount(1);
});

for (const [how, leave] of [
  ['the next photo is shown', page => editor(page).getByRole('button', { name: 'Next photo', exact: true }).press('Enter')],
  ['the editor is closed', page => editor(page).getByRole('button', { name: 'Close', exact: true }).click()],
]) test(`a text that is refused only after ${how} is there when the person comes back`, async ({ page }) => {
  await typeDuring(page, 'turn', async () => {
    await page.evaluate(async () => { // the save takes its time, too
      const { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService, wait = new Promise(resolve => { window.save = resolve; });
      storageService.savePhoto = async (...args) => { await wait; return savePhoto.apply(storageService, args); };
    });
    await leave(page);
    await expect(fold(page).and(page.locator('[aria-expanded="true"]'))).toHaveCount(0);
    await page.evaluate(() => window.save());
  });
  if (how.startsWith('the next')) {
    await expect(kept(page)).toHaveCount(0); // it belongs to the other photo
    await editor(page).getByRole('button', { name: 'Previous photo', exact: true }).press('Enter');
  } else await page.getByRole('img', { name: 'one', exact: true }).first().click();
  await expect(kept(page)).toContainText('Pre Evu');
  await expect(kept(page)).toHaveCount(1);
  await expect(editor(page)).not.toContainText('Changes could not be saved');
  expect(await asksBeforeReload(page)).toBe(true);
  await press(kept(page), 'Use here');
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre Evu' });
  await expect(kept(page)).toHaveCount(0);
});

test('a kept text can replace another one, and both are shown before', async ({ page }) => {
  await typeDuring(page, 'turn', () => box(page, 'Earlier scan number').fill('img200'));
  await box(page, 'Earlier scan number').fill('img300');
  await box(page, 'Earlier scan number').blur();
  await expect.poll(async () => (await shownDetails(page))?.originalScan).toBe('img300');
  const item = kept(page).filter({ hasText: 'Earlier scan number' });
  await expect(item).toContainText('img200');
  await expect(item).toContainText('img300');
  await expect(item.getByRole('button', { name: 'Use here', exact: true })).toHaveCount(0);
  await press(item, 'Replace');
  await expect.poll(async () => (await shownDetails(page)).originalScan).toBe('img200');
  await expect(item).toHaveCount(0);
});

test('a text typed right before "Use here" is pressed is not replaced unseen', async ({ page }) => {
  await typeDuring(page, 'turn', () => box(page, 'Earlier scan number').fill('img200'));
  const item = kept(page).filter({ hasText: 'Earlier scan number' });
  await box(page, 'Earlier scan number').fill('img300');
  await press(item, 'Use here');
  await expect(item.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
  await expect.poll(async () => (await shownDetails(page))?.originalScan).toBe('img300');
});

test('kept texts are there again when the person comes back to the photo, and a reload asks until then', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  expect(await asksBeforeReload(page)).toBe(true);
  await page.getByRole('img', { name: 'one', exact: true }).first().click();
  await expect(kept(page)).toContainText('Pre Evu');
  await expect(kept(page)).not.toBeFocused(); // nobody was typing
  await press(kept(page), 'Discard');
  expect(await asksBeforeReload(page)).toBe(false);
});

test('a kept text stays when another scan is shown, and can be used for that one', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  await page.getByRole('button', { name: /^Show this one/ }).click();
  await expect(row(page, 'File')).toHaveText('two.png', { timeout: 15000 });
  await expect(kept(page)).toContainText('Pre Evu');
  await press(kept(page), 'Use here');
  await expect.poll(async () => (await stored(page)).fileDetails).toEqual({ 'scan-2': { back: 'Pre Evu' } });
  await expect(kept(page)).toHaveCount(0);
});

test('a kept text that cannot be saved stays, and is added only once', async ({ page }) => {
  await typeDuring(page, 'turn');
  await back(page).fill('Album');
  await back(page).blur();
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Album' });
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService;
    storageService.savePhoto = async () => { throw new Error('Test failure'); };
    window.repair = () => { storageService.savePhoto = savePhoto; };
  });
  await press(kept(page), 'Use here');
  await expect(editor(page).getByRole('alert').filter({ hasText: 'Changes could not be saved' })).toBeVisible();
  await expect(kept(page)).toHaveCount(1);
  await page.evaluate(() => window.repair());
  await press(kept(page), 'Use here');
  await expect(kept(page)).toHaveCount(0);
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Album\nPre Evu' });
});

test('a text that failed to be saved is kept when its scan is gone later', async ({ page }) => {
  await typeDuring(page, 'turn', async () => {
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService;
      storageService.savePhoto = async (...args) => { storageService.savePhoto = savePhoto; throw new Error('Test failure'); };
    });
    await back(page).blur();
    await expect(editor(page).getByRole('alert').filter({ hasText: 'Changes could not be saved' })).toBeVisible();
    await expect(kept(page)).toHaveCount(0);
  });
  await expect(kept(page)).toContainText('Pre Evu');
  await expect(editor(page)).not.toContainText('Changes could not be saved');
});

test('an edit that was refused together with a kept text is still reported, and can be saved again', async ({ page }) => {
  const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
  await typeDuring(page, 'turn', async () => {
    await back(page).blur();
    await description.fill('Pri jazere');
    await description.blur();
    await page.waitForTimeout(500); // both saves are refused
  });
  await expect(kept(page)).toHaveCount(1);
  await expect(editor(page)).toContainText('Changes could not be saved');
  await expect(description).toHaveValue('Pri jazere');
  await press(kept(page), 'Use here');
  await expect.poll(async () => (await stored(page)).description).toBe('Pri jazere');
  expect(await shownDetails(page)).toEqual({ back: 'Pre Evu' });
  await expect(editor(page)).not.toContainText('Changes could not be saved');
});

test('closing or reloading the page asks while a kept text is there', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.type()); void dialog.accept(); });
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('deleting the photo ends the question before a reload', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  page.on('dialog', dialog => dialog.accept());
  await editor(page).getByRole('button', { name: 'Delete photo', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => asksBeforeReload(page)).toBe(false);
});

test('a text typed before a refused "Use here" is kept together with it', async ({ page }) => {
  await typeDuring(page, 'turn');
  await expect(kept(page)).toHaveCount(1);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService;
    storageService.savePhoto = async () => { throw new Error('Test failure'); };
    window.turnThenSave = () => {
      storageService.savePhoto = async (...args) => {
        storageService.savePhoto = savePhoto;
        // As another device does it: this page does not know.
        await storageService.adapter.saveResult('one', {}, stored => ({ ...stored, originalRevision: 'turned-again' }), true);
        return savePhoto.apply(storageService, args);
      };
    };
  });
  await back(page).fill('Nové');
  await back(page).blur(); // not saved: offline
  await expect(editor(page)).toContainText('Changes could not be saved');
  await page.evaluate(() => window.turnThenSave());
  await press(kept(page), 'Use here');
  await expect(kept(page)).toHaveCount(1);
  await expect(kept(page)).toContainText('Nové');
  await expect(kept(page).getByRole('button', { name: 'Use here', exact: true })).toBeFocused();
  await expect(kept(page)).toContainText('Pre Evu');
  await expect(back(page)).toHaveValue('');
  await press(kept(page), 'Use here');
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Nové\nPre Evu' });
  await expect(kept(page)).toHaveCount(0);
});

test('failed kept texts that are used again are not added twice', async ({ page }) => {
  await typeDuring(page, 'turn');
  await page.evaluate(async scanId => {
    const { keepText } = await import('/utils/keptTexts.ts'), { storageService } = await import('/services/storageService.ts'), { savePhoto } = storageService;
    keepText('one', { scanId, field: 'back', value: 'Od Jána' });
    storageService.savePhoto = async () => { throw new Error('Test failure'); };
    window.repair = () => { storageService.savePhoto = savePhoto; };
  }, SCAN);
  await expect(kept(page)).toHaveCount(2);
  const [first, second] = ['Pre Evu', 'Od Jána'].map(hasText => kept(page).filter({ hasText }));
  await press(first, 'Use here');
  await expect(back(page)).toHaveValue('Pre Evu');
  await press(second, 'Use here');
  await expect(back(page)).toHaveValue('Pre Evu\nOd Jána');
  await page.evaluate(() => window.repair());
  await press(first, 'Use here');
  await expect(kept(page)).toHaveCount(1);
  await press(second, 'Use here');
  await expect(kept(page)).toHaveCount(0);
  await expect.poll(() => shownDetails(page)).toEqual({ back: 'Pre Evu\nOd Jána' });
});

test('"Use here" counts a text that is still being typed', async ({ page }) => {
  await typeDuring(page, 'turn', () => box(page, 'Earlier scan number').fill('img200'));
  await expect(kept(page)).toHaveCount(2);
  const pressAtOnce = item => item.getByRole('button', { name: 'Use here', exact: true }).evaluate(button => button.click()); // the field keeps the focus
  await back(page).fill('Album');
  await pressAtOnce(kept(page).filter({ hasText: 'Pre Evu' }));
  await expect.poll(async () => (await shownDetails(page))?.back).toBe('Album\nPre Evu');
  await box(page, 'Earlier scan number').fill('img300');
  const item = kept(page).filter({ hasText: 'img200' });
  await pressAtOnce(item);
  await expect(item.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
  await expect.poll(async () => (await shownDetails(page)).originalScan).toBe('img300');
});

for (const [name, action, check] of [
  ['showing another scan', page => page.getByRole('button', { name: /^Show this one/ }).click(), async (page, scanId) => {
    await expect(row(page, 'File')).toHaveText('two.png');
    expect((await stored(page)).fileDetails[scanId]).toEqual({ back: 'Pre Evu' });
  }],
  ['separating a scan', page => page.getByRole('button', { name: /^Make it a photo of its own/ }).click(), async (page, scanId) => {
    await expect(page.getByRole('button', { name: /^Make it a photo of its own/ })).toHaveCount(0);
    expect((await stored(page)).fileDetails[scanId]).toEqual({ back: 'Pre Evu' });
  }],
  ['deleting a scan', page => page.getByRole('button', { name: /^Delete this scan/ }).click(), async (page, scanId) => {
    await expect(page.getByRole('button', { name: /^Delete this scan/ })).toHaveCount(0);
    expect((await stored(page)).fileDetails[scanId]).toEqual({ back: 'Pre Evu' });
  }],
]) test(`${name} saves a text first whose save had failed, or does not start`, async ({ page }) => {
  await openTwoScans(page);
  await page.getByRole('img', { name: 'one', exact: true }).first().click();
  await fold(page).click();
  const before = await stored(page), scanId = before.originalRevision ?? SCAN;
  page.on('dialog', dialog => dialog.accept());
  await page.evaluate(async () => {
    const { storageService: { adapter } } = await import('/services/storageService.ts'), { savePhoto } = adapter;
    adapter.savePhoto = async () => { throw new Error('Test failure'); };
    window.online = () => { adapter.savePhoto = savePhoto; };
  });
  await back(page).fill('Pre Evu');
  await back(page).blur();
  await expect(editor(page)).toContainText('Changes could not be saved');
  const alerts = editor(page).getByRole('alert'), count = await alerts.count();
  await action(page);
  await expect(alerts).toHaveCount(count + 1); // the action says that it failed
  expect((await stored(page)).otherScans).toEqual(before.otherScans);
  await expect(back(page)).toHaveValue('Pre Evu');
  await page.evaluate(() => window.online());
  await action(page);
  await check(page, scanId);
  await expect(editor(page)).not.toContainText('Changes could not be saved');
});

test('what is read again while the change of scans is still loading is not undone by it', async ({ page }) => {
  await openTwoScans(page);
  let load, asked;
  const wait = new Promise(resolve => { load = resolve; }), loading = new Promise(resolve => { asked = resolve; });
  await page.route('**/services/scanStorage.ts*', async route => { asked(); await wait; await route.continue(); });
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), refresh = storageService.refreshPhoto, answers = new Promise(resolve => { window.answer = resolve; });
    storageService.refreshPhoto = async id => { await answers; const photo = await refresh.call(storageService, id); window.answered = true; return photo; };
  });
  await page.getByRole('img', { name: 'one', exact: true }).first().click();
  const { originalRevision } = await stored(page), scanId = originalRevision ?? SCAN;
  await page.evaluate(async scanId => {
    const { storageService: { adapter } } = await import('/services/storageService.ts'), known = (await adapter.loadPhotos()).find(({ id }) => id === 'one');
    await adapter.savePhoto({ ...known, description: 'From elsewhere', fileDetails: { [scanId]: { back: 'Od Jána' } } }, false, known);
  }, scanId);
  page.on('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: /^Show this one/ }).click();
  await loading;
  await page.evaluate(() => window.answer());
  await expect.poll(() => page.evaluate(() => window.answered)).toBe(true);
  load();
  await expect(editor(page).getByRole('alert')).toHaveCount(1); // the person has not seen the new description
  expect(await stored(page)).toMatchObject({ description: 'From elsewhere', fileDetails: { [scanId]: { back: 'Od Jána' } } });
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('From elsewhere');
});

test('Slovak: the message, the field and the buttons', async ({ page }) => {
  await seed(page, { back: 'Album', path: 'a/b.tif' }, { language: 'sk' });
  await page.evaluate(async scanId => {
    const { keepText } = await import('/utils/keptTexts.ts');
    for (const [field, value] of [['back', 'Pre Evu'], ['path', 'c/d.tif']]) keepText('one', { scanId, field, value });
  }, SCAN);
  const items = editor(page).getByRole('list', { name: 'Neuložené texty', exact: true }).locator(':scope > li');
  await expect(items).toHaveCount(2);
  for (const item of await items.all()) await expect(item).toContainText('Obrázok sa medzitým zmenil, preto sa tento text neuložil.');
  await expect(items.nth(0)).toContainText('Text na rube');
  expect(await items.nth(0).getByRole('button').allTextContents()).toEqual(['Použiť tu', 'Zahodiť']);
  await expect(items.nth(1)).toContainText('a/b.tif');
  expect(await items.nth(1).getByRole('button').allTextContents()).toEqual(['Nahradiť', 'Zahodiť']);
});

test('the focus is not lost when the field goes and its text was saved', async ({ page }) => {
  await typeDuring(page, 'show');
  await expect(row(page, 'File')).toHaveText('two.png');
  await expect(kept(page)).toHaveCount(0);
  await expect(fold(page)).toBeFocused();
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

  test('texts typed before the page notices a turn on another device are kept', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    Object.assign(records.photos.one, { originalRevision: 'turned', originalUrl: `${records.photos.one.originalUrl}&turned=1` });
    records.photoFiles.one = { scans: { turned: JSON.parse(JSON.stringify(FULL)) } };
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect(kept(page)).toContainText(GONE);
    await expect(kept(page)).toContainText('Pre Annu');
    await expect(editor(page)).not.toContainText('Changes could not be saved');
    expect(records.photoFiles.one.scans).toEqual({ turned: FULL });
    // The page knows the turned picture now, so everything can be saved again.
    await expect(back(page)).toHaveValue('Pre Evu');
    await box(page, 'Path on disk').fill('c/b.tif');
    await box(page, 'Path on disk').blur();
    await expect.poll(() => records.photoFiles.one.scans).toEqual({ turned: { ...FULL, path: 'c/b.tif' } });
    await press(kept(page), 'Use here');
    await expect.poll(() => records.photoFiles.one.scans).toEqual({ turned: { ...FULL, path: 'c/b.tif', back: 'Pre Evu\nPre Annu' } });
    await expect(kept(page)).toHaveCount(0);
  });

  test('a saved text that somebody corrected before turning the picture is not reported', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    await back(page).fill('Pre Anu');
    await back(page).blur();
    await expect.poll(() => JSON.stringify(records.photoFiles.one)).toContain('Pre Anu');
    Object.assign(records.photos.one, { originalRevision: 'turned', originalUrl: `${records.photos.one.originalUrl}&turned=1` });
    records.photoFiles.one = { scans: { turned: { ...JSON.parse(JSON.stringify(FULL)), back: 'Pre Annu' } } };
    await box(page, 'Path on disk').fill('c/b.tif');
    await box(page, 'Path on disk').blur();
    await expect(kept(page)).toHaveCount(1);
    await expect(kept(page)).toContainText('c/b.tif');
    await expect(back(page)).toHaveValue('Pre Annu');
  });

  test('a field whose clearing was refused shows the stored text again', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    Object.assign(records.photos.one, { originalRevision: 'turned', originalUrl: `${records.photos.one.originalUrl}&turned=1` });
    records.photoFiles.one = { scans: { turned: JSON.parse(JSON.stringify(FULL)) } };
    await back(page).fill('');
    await back(page).blur();
    await expect(back(page)).toHaveValue('Pre Evu');
    await expect(kept(page)).toHaveCount(0);
    await expect(editor(page).getByRole('alert')).toHaveCount(0);
    expect(records.photoFiles.one.scans).toEqual({ turned: FULL });
  });

  test('without a connection a text stays in its field as not saved, and does not hold up other edits', async ({ page }) => {
    const { server, records } = await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).click();
    await page.waitForTimeout(700); // the photo was read again
    server.online = false;
    const failed = editor(page).getByRole('alert').filter({ hasText: 'Changes could not be saved' });
    await box(page, 'Text on the back').fill('Pre Annu');
    await box(page, 'Text on the back').blur();
    await expect(failed).toBeVisible({ timeout: 30000 });
    const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
    await description.fill('Pri jazere');
    await description.blur();
    await expect(failed).toBeHidden();
    await expect(failed).toBeVisible({ timeout: 30000 });
    await expect(box(page, 'Text on the back')).toHaveValue('Pre Annu');
    server.online = true;
    await expect.poll(() => records.photos.one.description, { timeout: 60000 }).toBe('Pri jazere');
    expect(records.photoFiles.one.scans[SCAN].back).toBe('Pre Evu');
    await box(page, 'Path on disk').fill('c/b.tif');
    await box(page, 'Path on disk').blur();
    await expect.poll(() => records.photoFiles.one.scans[SCAN]).toEqual({ ...FULL, back: 'Pre Annu', path: 'c/b.tif' });
    await expect(failed).toBeHidden();
  });

  for (const leaving of ['signing out', 'choosing another storage']) test(`${leaving} asks, and nobody else finds the kept text`, async ({ page }) => {
    await openCloudApp(page, { role: 'editor', data: data() });
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).waitFor();
    await page.evaluate(async scanId => (await import('/utils/keptTexts.ts')).keepText('one', { scanId, field: 'back', value: 'Pre Annu' }), SCAN);
    await expect(kept(page)).toHaveCount(1);
    await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
    const asked = [];
    page.on('dialog', dialog => { asked.push(dialog.message()); void dialog.accept(); });
    const loaded = page.waitForEvent('load');
    if (leaving === 'signing out') await page.getByRole('button', { name: /^Sign out/ }).click();
    else {
      const settings = page.getByRole('dialog');
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('button', { name: 'Data Storage', exact: true }).click();
      await settings.getByText('Browser Storage (IndexedDB)', { exact: true }).click();
      await settings.getByRole('button', { name: 'Save', exact: false }).click();
    }
    await loaded;
    expect(asked).toEqual([expect.stringContaining('Not everything is saved yet')]);
    if (leaving === 'signing out') {
      await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
      await page.evaluate(async () => {
        const { firebaseAppFor } = await import('/services/firebaseApp.ts'), { storageService } = await import('/services/storageService.ts');
        const auth = await import((await (await fetch('/services/firebaseApp.ts')).text()).match(/"([^"]*firebase_auth[^"]*)"/)[1]);
        await auth.signInWithCustomToken(auth.getAuth(firebaseAppFor(storageService.cloudConfig())), 'peter');
      });
      await page.reload();
      await page.getByRole('link', { name: /Garden/ }).first().click();
      await fold(page).waitFor();
    }
    expect(await page.evaluate(async () => (await import('/utils/keptTexts.ts')).keptTexts('one'))).toEqual([]);
  });

  test('kept texts are not there for the next person who signs in without a reload', async ({ page }) => {
    await openCloudApp(page, { role: 'editor', data: data() });
    const texts = () => page.evaluate(async () => (await import('/utils/keptTexts.ts')).keptTexts('one').map(({ value }) => value));
    const settings = page.getByRole('dialog'), auth = (step, ...args) => page.evaluate(async ({ step, args }) => {
      const { firebaseAppFor } = await import('/services/firebaseApp.ts'), { storageService } = await import('/services/storageService.ts');
      const auth = await import((await (await fetch('/services/firebaseApp.ts')).text()).match(/"([^"]*firebase_auth[^"]*)"/)[1]);
      await auth[step](auth.getAuth(firebaseAppFor(storageService.cloudConfig())), ...args);
    }, { step, args });
    const loadAgain = async () => { await page.getByRole('button', { name: 'Settings', exact: true }).click(); await settings.getByRole('button', { name: /^Close/ }).first().click(); };
    await page.evaluate(async scanId => { window.samePage = true; (await import('/utils/keptTexts.ts')).keepText('one', { scanId, field: 'back', value: 'Pre Annu' }); }, SCAN);
    // In another tab.
    await auth('signOut');
    await loadAgain();
    await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
    await auth('signInWithCustomToken', 'anna');
    await loadAgain();
    await page.getByRole('link', { name: /Garden/ }).first().waitFor();
    expect(await texts()).toEqual(['Pre Annu']); // the same person
    await auth('signOut');
    await loadAgain();
    await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
    await auth('signInWithCustomToken', 'peter');
    await loadAgain();
    await page.getByRole('link', { name: /Garden/ }).first().click();
    await fold(page).waitFor();
    expect(await page.evaluate(() => window.samePage)).toBe(true);
    expect(await texts()).toEqual([]);
    await expect(kept(page)).toHaveCount(0);
    expect(await asksBeforeReload(page)).toBe(false);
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
