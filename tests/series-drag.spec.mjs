import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 1100 } }); // two rows of prints above the bar

const wedding = { id: 'wed', name: 'Svadba' }, trip = { id: 'trip', name: 'Výlet' };
const records = [
  { id: 'alone', dateOfPhoto: '1960' },
  { id: 'w1', dateOfPhoto: '1961-05-01', series: wedding },
  { id: 'w2', dateOfPhoto: '1961-05-03', series: { ...wedding, cover: true } },
  { id: 'later', dateOfPhoto: '1961-06-02' },
  { id: 't1', dateOfPhoto: '1970-08', series: trip },
  { id: 'last', dateOfPhoto: '1971' },
  { id: 'undated', dateOfPhoto: '' },
];
const seed = async (page, { photos = records, groupSeries = true, language = 'en' } = {}) => {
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
  return Object.fromEntries((await storageService.loadPhotos()).map(({ id, series }) => [id, series?.id ?? null]));
});
const tile = (page, name) => page.locator('main .rk-tile:visible').filter({ has: page.getByRole('img', { name, exact: true }) });
const card = (page, id) => page.locator(`main [data-series="${id}"]:visible`);
const bar = page => page.locator('[data-series-bar]');
const inBar = (page, id) => bar(page).locator(`[data-series-drop="${id}"]`);
const center = async locator => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
const grab = async (page, name) => {
  const [x, y] = await center(tile(page, name).locator('.rk-frame'));
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 12, y + 4, { steps: 3 });
  await expect(bar(page)).toBeVisible();
};
const dropOn = async (page, locator) => { await page.mouse.move(...await center(locator), { steps: 4 }); await page.mouse.up(); await expect(bar(page)).toHaveCount(0); };
const changed = page => page.getByRole('status').filter({ hasText: 'Photos changed' });

test('the closest series come first, whatever the precision of the dates', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async () => {
    const { collectSeries, nearestSeries } = await import('/utils/photoSeries.ts');
    const at = (id, ...dates) => dates.map((dateOfPhoto, index) => ({ id: id + index, dateOfPhoto, series: { id, name: id } }));
    const all = collectSeries([...at('undated', ''), ...at('b1990', '1990'), ...at('split', '1950', '1985'), ...at('xmas', '1989-12-24'), ...at('a1970', '1970-01')]);
    const order = dateOfPhoto => nearestSeries({ id: 'p', dateOfPhoto }, all).map(series => series.id);
    return [order('1989-12'), order('1984'), order(''), nearestSeries(at('xmas', '1989')[0], all).map(series => series.id)];
  })).toEqual([
    ['xmas', 'b1990', 'split', 'a1970', 'undated'], ['split', 'xmas', 'b1990', 'a1970', 'undated'],
    ['a1970', 'b1990', 'split', 'undated', 'xmas'], ['xmas', 'b1990', 'split', 'a1970', 'undated'],
  ]);
});

test('a photo dropped on a series joins it, and that can be undone', async ({ page }) => {
  await seed(page);
  await grab(page, 'alone');
  await page.mouse.move(...await center(card(page, 'wed')), { steps: 4 });
  await expect(card(page, 'wed')).toHaveAttribute('data-drop-over', '');
  await page.mouse.up();
  await expect(changed(page)).toContainText('1');
  await expect(card(page, 'wed')).not.toHaveAttribute('data-drop-over', '');
  await expect(tile(page, 'alone')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0); // the photo did not open
  expect((await stored(page)).alone).toBe('wed');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(tile(page, 'alone')).toBeVisible();
  expect((await stored(page)).alone).toBe(null);
  await tile(page, 'alone').click(); // a click still opens it
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('the bar offers the closest series first; a photo without a date gets them by name', async ({ page }) => {
  await seed(page);
  const offered = () => bar(page).locator('[data-series-drop]').evaluateAll(items => items.map(item => item.dataset.seriesDrop));
  await grab(page, 'last');
  expect(await offered()).toEqual(['trip', 'wed']);
  await dropOn(page, inBar(page, 'wed'));
  await expect(changed(page)).toBeVisible();
  expect((await stored(page)).last).toBe('wed');
  await grab(page, 'undated');
  expect(await offered()).toEqual(['wed', 'trip']);
  await page.mouse.up();
});

test('from an open series photos are taken out or moved; the last one closes it', async ({ page }) => {
  await seed(page);
  await card(page, 'wed').click();
  await grab(page, 'w1');
  await expect(bar(page).locator('.series-drop').first()).toHaveText('Take out of the series');
  await expect(inBar(page, 'wed')).toHaveCount(0); // it is there already
  await dropOn(page, bar(page).getByText('Take out of the series'));
  await expect(tile(page, 'w1')).toHaveCount(0);
  expect((await stored(page)).w1).toBe(null);
  await grab(page, 'w2');
  await dropOn(page, inBar(page, 'trip'));
  await expect(page.getByRole('heading', { level: 1, name: 'Photos' })).toBeVisible();
  expect((await stored(page)).w2).toBe('trip');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(card(page, 'wed')).toBeVisible();
});

test('a photo dropped on another photo starts a series with both', async ({ page }) => {
  await seed(page, { photos: records.filter(photo => !photo.series) }); // there is no series yet
  await grab(page, 'alone');
  await page.mouse.move(...await center(tile(page, 'last').locator('.rk-frame')), { steps: 4 });
  await expect(tile(page, 'last')).toHaveAttribute('data-drop-over', '');
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: 'Add to series', exact: true });
  await expect(dialog).toContainText('Photos selected: 2');
  await expect(dialog.getByRole('textbox', { name: 'Name of the series' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(Object.values(await stored(page)).filter(Boolean)).toEqual([]);
  await grab(page, 'alone');
  await dropOn(page, tile(page, 'last').locator('.rk-frame'));
  await page.keyboard.type('Leto');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^Leto, / })).toBeVisible();
  await expect(changed(page)).toContainText('2');
  const { alone, last, later } = await stored(page);
  expect(alone).toBeTruthy();
  expect([last, later]).toEqual([alone, null]);
});

test('the bar starts a series too; in an open series photos are no place to drop', async ({ page }) => {
  await seed(page);
  await card(page, 'wed').click();
  await grab(page, 'w1');
  await dropOn(page, tile(page, 'w2').locator('.rk-frame'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await grab(page, 'w1');
  await dropOn(page, bar(page).getByText('New series'));
  await expect(page.getByRole('dialog')).toContainText('Photos selected: 1');
  await page.keyboard.type('Obrad');
  await page.keyboard.press('Enter');
  await expect(changed(page)).toContainText('1');
  const { w1, w2 } = await stored(page);
  expect(w2).toBe('wed');
  expect(w1).toBeTruthy();
  expect(w1).not.toBe('wed');
});

test('dragging a selected photo moves all selected ones', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await tile(page, 'alone').click();
  await tile(page, 'later').click();
  await grab(page, 'later');
  await dropOn(page, card(page, 'trip'));
  await expect(changed(page)).toContainText('2');
  expect(await stored(page)).toMatchObject({ alone: 'trip', later: 'trip', last: null });
});

test('Escape and letting go elsewhere change nothing', async ({ page }) => {
  await seed(page);
  await card(page, 'wed').click();
  await grab(page, 'w1');
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByRole('heading', { level: 1, name: 'Svadba' })).toBeVisible();
  await grab(page, 'w1');
  await page.mouse.up();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(changed(page)).toHaveCount(0);
  expect((await stored(page)).w1).toBe('wed');
});

test('a slip at the bottom of the screen, where the bar appears under the mouse, drops nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await seed(page);
  const [x] = await center(tile(page, 'alone').locator('.rk-frame'));
  await page.mouse.move(x, 480); await page.mouse.down(); await page.mouse.move(x + 12, 484, { steps: 3 });
  await expect(bar(page)).toBeVisible();
  expect((await bar(page).boundingBox()).y).toBeLessThan(480);
  await expect(page.locator('[data-drop-over]')).toHaveCount(0);
  await page.mouse.up();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(changed(page)).toHaveCount(0);
});

test('nothing can be dragged in view mode or without series', async ({ page }) => {
  await seed(page);
  const tryDrag = async () => {
    const [x, y] = await center(tile(page, 'alone').locator('.rk-frame'));
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y + 10, { steps: 4 });
    await expect(bar(page)).toHaveCount(0);
    await page.mouse.up();
  };
  await page.getByRole('switch').first().click();
  await tryDrag();
  await seed(page, { groupSeries: false });
  await tryDrag();
});

test('the page scrolls near its edges', async ({ page }) => {
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `n${index}`, dateOfPhoto: `${1900 + index}` }));
  await seed(page, { photos: [...many, ...records] });
  await grab(page, 'n0');
  const box = await bar(page).boundingBox();
  await page.mouse.move(400, box.y - 15, { steps: 3 });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(400);
  await page.mouse.move(400, box.y + box.height / 2);
  const stopped = await page.evaluate(() => scrollY);
  await page.waitForTimeout(300);
  expect(Math.abs(await page.evaluate(() => scrollY) - stopped)).toBeLessThan(40);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('when saving stops, the rest can be tried again', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await tile(page, 'alone').click();
  await tile(page, 'later').click();
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const change = storageService.changePhoto.bind(storageService);
    let calls = 0;
    storageService.changePhoto = (...args) => ++calls === 2 ? Promise.reject(new Error('offline')) : change(...args);
  });
  await grab(page, 'later');
  await dropOn(page, card(page, 'trip'));
  await expect(page.getByRole('alert')).toContainText('Photos not saved: 1 / 2');
  await page.getByRole('alert').getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(changed(page)).toContainText('2');
  expect(await stored(page)).toMatchObject({ alone: 'trip', later: 'trip' });
});
