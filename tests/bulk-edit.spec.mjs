import { test, expect } from '@playwright/test';

const records = [
  { id: 'one', dateOfPhoto: '1961', location: 'Senica', unconfirmed: { date: true } },
  { id: 'two', dateOfPhoto: '1962', location: 'Gbely', aiMetadata: { dateOfPhoto: { value: '1962', sourcePhotoIds: [] } } },
  { id: 'three', dateOfPhoto: '1963', location: 'Senica' },
  { id: 'four', dateOfPhoto: '1964' },
  { id: 'five', dateOfPhoto: '', location: 'Gbely' },
];
const seed = async (page, language = 'en') => {
  await page.goto('/');
  await page.evaluate(async ({ records, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 60, 40);
    for (const record of records) await storageService.savePhoto({ ...record, fileName: `${record.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: record.id, people: ['Anna'], tags: [], faceTags: [], isRestoring: false });
  }, { records, language });
  await page.reload();
};
const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return Object.fromEntries((await storageService.loadPhotos()).map(({ id, dateOfPhoto, location, unconfirmed, aiMetadata, people }) =>
    [id, { date: dateOfPhoto, place: location, unsure: [Boolean(unconfirmed?.date), Boolean(unconfirmed?.location)], ai: Boolean(aiMetadata?.dateOfPhoto), people }]));
});
const row = (date, place, unsure = [false, false], ai = false) => ({ date, place, unsure, ai, people: ['Anna'] });
const original = {
  one: row('1961', 'Senica', [true, false]), two: row('1962', 'Gbely', [false, false], true), three: row('1963', 'Senica'), four: row('1964', undefined), five: row('', 'Gbely'),
};
const tile = (page, name) => page.locator('main .rk-tile').filter({ has: page.getByRole('img', { name, exact: true }) });
const startSelecting = page => page.getByRole('button', { name: 'Select', exact: true }).click();
const openDialog = async page => {
  await page.getByRole('button', { name: 'Change date and place', exact: true }).click();
  return page.getByRole('dialog', { name: 'Change date and place', exact: true });
};
/** The next writes of photo changes fail, as when the connection is lost; the first `after` succeed. */
const breakSaving = (page, after = 0) => page.evaluate(async after => {
  const { storageService } = await import('/services/storageService.ts');
  const save = storageService.changePhoto;
  let calls = 0;
  storageService.changePhoto = function (...args) { return calls++ < after ? save.apply(this, args) : Promise.reject(new Error('offline')); };
  window.repairSaving = () => { storageService.changePhoto = save; };
}, after);

test('date and place are entered on the selected photos only, and undone with their marks', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  await expect(page.getByRole('button', { name: 'Change date and place', exact: true })).toBeDisabled();
  await tile(page, 'one').click();
  await tile(page, 'two').click();
  await tile(page, 'four').click();
  await tile(page, 'four').click(); // and off again
  await expect(tile(page, 'one')).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, 'four')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('region', { name: 'Select photos' })).toContainText('Photos selected: 2');

  const dialog = await openDialog(page);
  await expect(dialog).toContainText('Now: 1961 (1) · 1962 (1)');
  const save = dialog.getByRole('button', { name: 'Save (2)', exact: true });
  await expect(save).toBeDisabled(); // nothing chosen to change
  await dialog.getByRole('radio', { name: 'Date Taken: Set a date' }).check();
  await expect(save).toBeDisabled(); // no date yet
  await dialog.getByRole('combobox', { name: 'New date precision' }).selectOption('date');
  await dialog.getByRole('spinbutton', { name: 'New date year' }).fill('1970');
  await dialog.getByRole('combobox', { name: 'New date month' }).selectOption('2');
  await dialog.getByRole('spinbutton', { name: 'New date day' }).fill('30');
  await expect(save).toBeDisabled(); // no such day
  await dialog.getByRole('spinbutton', { name: 'New date day' }).fill('28');
  await expect(dialog.getByRole('note').filter({ hasText: 'lose the date' })).toHaveText('Photos that lose the date they have now: 2');
  await dialog.getByRole('radio', { name: 'Location: Set a place' }).check();
  await dialog.getByRole('combobox', { name: 'New place' }).fill('  Senica ');
  await dialog.getByRole('checkbox', { name: 'Unconfirmed: Location' }).check();
  await expect(dialog.getByRole('note').filter({ hasText: 'lose the place' })).toHaveText('Photos that lose the place they have now: 1');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Photos changed: 2')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Select photos' })).toHaveCount(0);
  const changed = row('1970-02-28', 'Senica', [false, true]);
  expect(await stored(page)).toEqual({ ...original, one: changed, two: changed });
  await expect(tile(page, 'one')).toContainText('February 28, 1970');

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('The change was undone.')).toBeVisible();
  expect(await stored(page)).toEqual(original);
  await expect(tile(page, 'two')).toContainText('1962');
  await expect(tile(page, 'two').getByLabel('AI suggested').first()).toBeVisible();
});

test('undo leaves alone what was changed again since', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  await page.getByRole('button', { name: 'Select all (5)', exact: true }).click();
  const dialog = await openDialog(page);
  await dialog.getByRole('radio', { name: 'Location: Set a place' }).check();
  await dialog.getByRole('combobox', { name: 'New place' }).fill('Brno');
  await dialog.getByRole('button', { name: 'Save (5)', exact: true }).click();
  await expect(page.getByText('Photos changed: 5')).toBeVisible();
  await tile(page, 'three').click();
  await page.getByRole('combobox', { name: 'Location', exact: true }).fill('Praha'); await page.getByRole('combobox', { name: 'Location', exact: true }).blur();
  await expect.poll(async () => (await stored(page)).three.place).toBe('Praha');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('The change was undone.')).toBeVisible();
  expect(await stored(page)).toEqual({ ...original, three: row('1963', 'Praha') });
});

test('a date can be removed; cancelling changes nothing', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  await tile(page, 'one').click();
  await tile(page, 'three').click();
  let dialog = await openDialog(page);
  await dialog.getByRole('radio', { name: 'Date Taken: Remove the date' }).check();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await stored(page)).toEqual(original);
  dialog = await openDialog(page); // the selection is still there
  await dialog.getByRole('radio', { name: 'Date Taken: Remove the date' }).check();
  await dialog.getByRole('button', { name: 'Save (2)', exact: true }).click();
  await expect(page.getByText('Photos changed: 2')).toBeVisible();
  expect(await stored(page)).toEqual({ ...original, one: row('', 'Senica'), three: row('', 'Senica') });
});

test('Shift selects a range, and the selection outlives a filter', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  await tile(page, 'two').click();
  await tile(page, 'four').click({ modifiers: ['Shift'] });
  const bar = page.getByRole('region', { name: 'Select photos' });
  await expect(bar).toContainText('Photos selected: 3');
  await page.getByRole('searchbox').fill('Senica');
  await expect(page.locator('main .rk-tile')).toHaveCount(2);
  await expect(bar).toContainText('Photos selected: 3 (hidden by filters: 2)');
  await bar.getByRole('button', { name: 'Select all (2)', exact: true }).click();
  await expect(bar).toContainText('Photos selected: 4 (hidden by filters: 2)');
  await bar.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await expect(bar).toContainText('Tap photos to select them.');
  await bar.getByRole('button', { name: 'Stop selecting', exact: true }).click();
  await tile(page, 'one').click(); // opens again
  await expect(page.getByRole('combobox', { name: 'Location', exact: true })).toBeVisible();
});

test('photos that could not be saved stay unchanged and can be tried again', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  for (const name of ['one', 'two', 'three']) await tile(page, name).click();
  const dialog = await openDialog(page);
  await dialog.getByRole('radio', { name: 'Location: Set a place' }).check();
  await dialog.getByRole('combobox', { name: 'New place' }).fill('Brno');
  await breakSaving(page, 1);
  await dialog.getByRole('button', { name: 'Save (3)', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Photos not saved: 2 / 3');
  const places = async () => Object.values(await stored(page)).map(photo => photo.place).sort();
  expect(await places()).toEqual(['Brno', 'Gbely', 'Gbely', 'Senica', undefined].sort());
  await page.evaluate(() => window.repairSaving());
  await dialog.getByRole('button', { name: 'Try again (2)', exact: true }).click();
  await expect(page.getByText('Photos changed: 3')).toBeVisible();
  expect(await places()).toEqual(['Brno', 'Brno', 'Brno', 'Gbely', undefined].sort());

  await breakSaving(page, 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Photos not put back yet: 2')).toBeVisible();
  await page.evaluate(() => window.repairSaving());
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByText('The change was undone.')).toBeVisible();
  expect(await stored(page)).toEqual(original);
});

test('selecting belongs to edit mode', async ({ page }) => {
  await seed(page);
  await startSelecting(page);
  await tile(page, 'one').click();
  await page.getByRole('switch', { name: 'Edit mode' }).click();
  await expect(page.getByRole('region', { name: 'Select photos' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0);
});

for (const width of [700, 1024, 1280, 1440]) test(`Select stays in reach on a scrolled page (${width}px)`, async ({ page }) => {
  await page.setViewportSize({ width, height: 400 });
  await seed(page);
  await expect(page.locator('main .rk-tile')).toHaveCount(5);
  await page.evaluate(() => { document.querySelector('main').style.minHeight = '3000px'; window.scrollTo(0, 600); });
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(600);
  const select = page.getByRole('button', { name: 'Select', exact: true });
  await expect(select).toHaveCount(1);
  await expect(select).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('with a mouse the circle on a photo starts selecting', async ({ page }) => {
  await seed(page);
  const circle = name => tile(page, name).locator('.rk-check');
  const bar = page.getByRole('region', { name: 'Select photos' });
  await expect(page.locator('main .rk-check')).toHaveCount(5);
  await circle('two').click();
  await expect(bar).toContainText('Photos selected: 1');
  await circle('four').click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('Photos selected: 3');
  await circle('two').click();
  await expect(bar).toContainText('Photos selected: 2');
  await bar.getByRole('button', { name: 'Stop selecting', exact: true }).click();
  await circle('one').click({ modifiers: ['Shift'] }); // a new selection has no range to go on from
  await expect(bar).toContainText('Photos selected: 1');
  await bar.getByRole('button', { name: 'Stop selecting', exact: true }).click();
  await page.getByRole('switch', { name: 'Edit mode' }).click();
  await expect(page.locator('main .rk-check')).toHaveCount(0);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 900, height: 700 } });
  test('the circles appear only while selecting', async ({ page }) => {
    await seed(page);
    await expect(page.locator('main .rk-tile')).toHaveCount(5);
    await expect(page.locator('main .rk-check')).toHaveCount(0);
    await startSelecting(page);
    await expect(page.locator('main .rk-check')).toHaveCount(5);
  });
});

for (const language of ['en', 'sk']) test(`everything fits a phone (${language})`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page, language);
  const sk = language === 'sk';
  await page.getByRole('button', { name: sk ? 'Vybrať' : 'Select', exact: true }).click();
  await tile(page, 'one').click();
  await tile(page, 'five').click();
  const bar = await page.getByRole('region', { name: sk ? 'Vybrať fotky' : 'Select photos' }).boundingBox();
  const tabs = await page.locator('nav.fixed').boundingBox();
  expect(bar.y + bar.height).toBeLessThanOrEqual(tabs.y + 1);
  const name = sk ? 'Zmeniť dátum a miesto' : 'Change date and place';
  await page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await dialog.getByRole('radio').nth(1).check();
  await dialog.getByRole('radio').nth(4).check();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const box = await dialog.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(740);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
