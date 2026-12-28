import { test, expect } from '@playwright/test';

const wedding = { id: 'wed', name: 'Svadba' };
const records = [
  { id: 'alone', dateOfPhoto: '1960' },
  { id: 'w1', dateOfPhoto: '1961-05-01', series: wedding },
  { id: 'between', dateOfPhoto: '1961-05-02' },
  { id: 'w2', dateOfPhoto: '1961-05-03', location: 'Gbely', series: { ...wedding, cover: true } },
  { id: 'w3', dateOfPhoto: '1961', series: wedding },
  { id: 'late', dateOfPhoto: '1970' },
];
const seed = async (page, { groupSeries = true, photos = records, language = 'en' } = {}) => {
  await page.goto('/');
  await page.evaluate(async ({ photos, groupSeries, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local', groupSeries });
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 60, 40);
    for (const photo of photos) await storageService.savePhoto({ fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1,
      description: photo.id, people: [], tags: [], faceTags: [], isRestoring: false, ...photo });
  }, { photos, groupSeries, language });
  await page.reload();
  await expect(page.locator('main .rk-tile:visible').first()).toBeVisible();
};
const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return Object.fromEntries((await storageService.loadPhotos()).map(({ id, series }) => [id, series ?? null]));
});
const tiles = page => page.locator('main .rk-tile:visible');
const tile = (page, name) => tiles(page).filter({ has: page.getByRole('img', { name, exact: true }) });
const seriesTile = (page, name = 'Svadba') => page.locator('[data-series]').and(page.getByLabel(new RegExp(`^${name}, `)));
const captions = page => tiles(page).evaluateAll(items => items.map(item => item.dataset.series ? `[${item.dataset.series}]` : item.title));
const select = page => page.getByRole('button', { name: 'Select', exact: true }).click();
const addDialog = async page => {
  await page.getByRole('button', { name: 'Add to series', exact: true }).click();
  return page.getByRole('dialog', { name: 'Add to series', exact: true });
};
const editDialog = async page => {
  await page.getByRole('button', { name: 'Edit series', exact: true }).click();
  return page.getByRole('dialog', { name: 'Edit series', exact: true });
};

test('the rules: names, covers, dates and unchanged photos', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { collectSeries, groupPhotos, seriesDates, putInSeries, editSeries } = await import('/utils/photoSeries.ts');
    const photo = (id, dateOfPhoto, series, more) => ({ id, dateOfPhoto, series, ...more });
    const renamedHalfway = [photo('a', '', { id: 's', name: 'Old' }), photo('b', '', { id: 's', name: 'New' }), photo('c', '', { id: 's', name: 'New' })];
    const same = photo('x', '', { id: 's', name: 'S', cover: true });
    const dates = (...values) => seriesDates(values.map(([date, unsure]) => photo('p', date, undefined, unsure && { unconfirmed: { date: true } })), 'en').replace(/[\u2009\u00a0]/g, ' ');
    return {
      names: collectSeries(renamedHalfway).map(series => [series.name, series.cover.id]),
      apart: groupPhotos([photo('a', '', { id: '1', name: 'Vianoce' }), photo('b', '', { id: '2', name: 'Vianoce' })]).length,
      dates: [dates(['2003'], ['2003-08-04'], ['2003-08-03']), dates(['1988'], ['1990-01']), dates(['2003-08'], ['']), dates(['1988', true], ['1988', true]), dates(['1988', true], ['1988']), dates([''])],
      unchanged: [putInSeries(same, { id: 's', name: 'S' }) === same, editSeries(same, 's', { name: 'S', coverId: 'x' }) === same, editSeries(same, 'other', null) === same],
      moved: putInSeries(same, { id: 't', name: 'T' }).series,
      out: 'series' in putInSeries(same, null),
      uncovered: editSeries(same, 's', { name: 'S', coverId: 'y' }).series,
    };
  });
  expect(result).toEqual({
    names: [['New', 'a']], apart: 2,
    dates: ['August 3 – 4, 2003', '1988–1990', 'August 2003', '1988 (?)', '1988', ''],
    unchanged: [true, true, true], moved: { id: 't', name: 'T' }, out: false, uncovered: { id: 's', name: 'S' },
  });
});

test('series are grouped by default, until the setting is turned off', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' }); // nothing chosen about series
  });
  await page.goto('/');
  await expect(tiles(page)).toHaveCount(4);
  await expect(seriesTile(page)).toContainText('3');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: /Group photo series/ })).toBeChecked();
  await page.getByRole('checkbox', { name: /Group photo series/ }).uncheck();
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(tiles(page)).toHaveCount(6);
  await page.goto('/');
  await expect(tiles(page)).toHaveCount(6);
  await expect(seriesTile(page)).toHaveCount(0);
});

test('series are grouped only when the setting is on', async ({ page }) => {
  await seed(page, { groupSeries: false });
  await expect(tiles(page)).toHaveCount(6);
  await expect(seriesTile(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('checkbox', { name: /Group photo series/ }).check();
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(tiles(page)).toHaveCount(4);
  await expect(seriesTile(page)).toContainText('3');
  expect(await captions(page)).toEqual(['alone', '[wed]', 'between', 'late']); // "1961" sorts to the start of that year
});

test('an open series has only its photos, for browsing and for Play, and leads back to the same place', async ({ page }) => {
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `n${index}`, dateOfPhoto: `${1900 + index}` }));
  await seed(page, { photos: [...many, ...records] });
  for (let i = 0; i < 6 && !await seriesTile(page).count(); i++) { await page.mouse.wheel(0, 4000); await page.waitForTimeout(150); }
  await seriesTile(page).scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(300);
  await seriesTile(page).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Svadba' })).toBeVisible();
  expect(await captions(page)).toEqual(['w3', 'w1', 'w2']);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await tile(page, 'w1').click();
  await expect(page.getByText('2 / 3', { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Svadba' })).toBeVisible(); // only the photo closed
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Photos' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  await expect(seriesTile(page)).toBeFocused();
  await seriesTile(page).click();
  await page.getByRole('button', { name: 'Back to all photos' }).click();
  await expect(seriesTile(page)).toBeVisible();
});

test('search shows a series with its matching photos, also by its name', async ({ page }) => {
  await seed(page);
  const search = page.getByPlaceholder(/Search/).first();
  await search.fill('Gbely');
  await expect(tiles(page)).toHaveCount(1);
  await seriesTile(page).click();
  expect(await captions(page)).toEqual(['w2']);
  await search.fill('svadba');
  await expect(tiles(page)).toHaveCount(3);
});

test('selected photos make a series, join one, leave it, and each change can be undone', async ({ page }) => {
  await seed(page);
  await select(page);
  await tile(page, 'alone').click();
  await tile(page, 'late').click();
  let dialog = await addDialog(page);
  await expect(dialog.getByRole('button', { name: 'Save (2)' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Name of the series' }).fill('  Vianoce ');
  await dialog.getByRole('button', { name: 'Save (2)' }).click();
  await expect(seriesTile(page, 'Vianoce')).toBeVisible();
  const made = await stored(page);
  expect(made.alone.name).toBe('Vianoce');
  expect(made.late).toEqual(made.alone);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(tile(page, 'late')).toBeVisible();
  expect((await stored(page)).alone).toBeNull();

  await select(page);
  await tile(page, 'between').click();
  dialog = await addDialog(page);
  await dialog.getByRole('radio', { name: 'Existing series' }).check();
  await dialog.getByRole('combobox', { name: 'Choose a series' }).selectOption('wed');
  await dialog.getByRole('button', { name: 'Save (1)' }).click();
  await expect(tiles(page)).toHaveCount(3);
  expect((await stored(page)).between).toEqual(wedding);

  await select(page);
  await seriesTile(page).click(); // selects all its photos
  await expect(page.getByRole('region', { name: 'Select photos' })).toContainText('Photos selected: 4');
  dialog = await addDialog(page);
  await dialog.getByRole('radio', { name: 'Take out of the series' }).check();
  await dialog.getByRole('button', { name: 'Save (4)' }).click();
  await expect(tiles(page)).toHaveCount(6);
  expect(Object.values(await stored(page)).every(series => series === null)).toBe(true);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(tiles(page)).toHaveCount(3);
  expect((await stored(page)).w2).toEqual({ ...wedding, cover: true });
});

test('a series is renamed, gets another cover, and is dissolved', async ({ page }) => {
  await seed(page);
  await seriesTile(page).click();
  let dialog = await editDialog(page);
  await dialog.getByRole('textbox', { name: 'Name of the series' }).fill('Svadba v Gbeloch');
  await expect(dialog.getByRole('radio', { name: 'w2' })).toBeChecked();
  await dialog.getByRole('radio', { name: 'w1' }).check();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Svadba v Gbeloch' })).toBeVisible();
  const name = 'Svadba v Gbeloch';
  expect(await stored(page)).toMatchObject({ w1: { id: 'wed', name, cover: true }, w2: { id: 'wed', name }, w3: { id: 'wed', name } });
  expect((await stored(page)).w2.cover).toBeUndefined();

  dialog = await editDialog(page);
  await dialog.getByRole('button', { name: 'Dissolve series' }).click();
  await expect(dialog).toContainText('The photos stay');
  await dialog.getByRole('button', { name: 'Dissolve', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Photos' })).toBeVisible();
  await expect(tiles(page)).toHaveCount(6);
});

test('when saving stops halfway, the rest can be tried again', async ({ page }) => {
  await seed(page);
  await seriesTile(page).click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const save = storageService.changePhoto;
    let calls = 0;
    storageService.changePhoto = function (...args) { return calls++ < 1 ? save.apply(this, args) : Promise.reject(new Error('offline')); };
    window.repairSaving = () => { storageService.changePhoto = save; };
  });
  const dialog = await editDialog(page);
  await dialog.getByRole('textbox', { name: 'Name of the series' }).fill('Nová');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Photos not saved: 2 / 3');
  await page.evaluate(() => window.repairSaving());
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toHaveCount(0);
  expect(Object.values(await stored(page)).filter(Boolean).map(series => series.name)).toEqual(['Nová', 'Nová', 'Nová']);
});

test('in view mode a series opens but cannot be edited; a deleted cover is replaced', async ({ page }) => {
  await seed(page, { photos: records.filter(photo => photo.id !== 'w2') });
  await page.locator('main').getByRole('switch').first().click();
  await seriesTile(page).click();
  await expect(tiles(page)).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Edit series' })).toHaveCount(0);
});

for (const language of ['en', 'sk']) test(`a series fits a phone (${language})`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page, { language });
  await seriesTile(page).click();
  await expect(tiles(page)).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
