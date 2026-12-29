import { test, expect } from '@playwright/test';
import UTIF from 'utif2';
import { archive, openCloudApp, photo } from './cloud-app.mjs';

const MARK = 'Needs rescanning';
const tiles = page => page.locator('main .rk-tile:visible');
const tile = (page, id) => page.locator(`[data-photo="${id}"]:visible`);
const filter = page => page.getByRole('button', { name: MARK, exact: true });
const checkbox = page => page.getByRole('checkbox', { name: MARK, exact: true });
const query = page => new URL(page.url()).search;
const stored = page => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.loadPhotos());

/** A scan of noise, black from row `end` on. */
const scan = (end = 100) => {
  const width = 200, height = 100, rgba = new Uint8Array(width * height * 4);
  for (let at = 0, seed = 7; at < rgba.length; at++) {
    seed = seed * 16807 % 2147483647;
    rgba[at] = at % 4 === 3 ? 255 : at < end * width * 4 ? 20 + seed % 200 : 0;
  }
  return Buffer.from(UTIF.encodeImage(rgba, width, height));
};
const upload = async (page, files) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: 'image/tiff', buffer })));
};
/** Fills the archive with photos that have the given marks, then opens `address`. */
const start = async (page, marks, address = '') => {
  await page.goto('/');
  await page.evaluate(async marks => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 60, 40);
    for (const [id, needsRescan] of Object.entries(marks)) await storageService.savePhoto({ id, fileName: `${id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1, description: id,
      people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false, ...(needsRescan === null ? {} : { needsRescan }) });
  }, marks);
  await page.goto(`/${address}`);
};

test('a black band at any edge counts, a thin one or a dark picture does not', async ({ page }) => {
  await page.goto('/');
  const results = await page.evaluate(async () => {
    const { isBrokenOff } = await import('/utils/brokenScan.ts');
    const width = 200, height = 100;
    /** Noise in which `value(x, y)` replaces the pixels it gives a shade for. */
    const picture = value => {
      const rgba = new Uint8Array(width * height * 4);
      for (let at = 0, seed = 7; at < rgba.length; at += 4) {
        const shade = value((at / 4) % width, Math.floor(at / 4 / width));
        for (let channel = 0; channel < 3; channel++) { seed = seed * 16807 % 2147483647; rgba[at + channel] = shade ?? 20 + seed % 200; }
        rgba[at + 3] = 255;
      }
      return { width, height, rgba };
    };
    const band = (edge, size, shade = () => 0) => picture((x, y) => ({ bottom: height - 1 - y, top: y, left: x, right: width - 1 - x })[edge] < size ? shade(x, y) : undefined);
    const both = pixels => [isBrokenOff(pixels), isBrokenOff(pixels, 6)];
    return {
      noise: both(picture(() => undefined)),
      bottom: both(band('bottom', 5)), thinBottom: both(band('bottom', 4)),
      top: both(band('top', 5)), thinTop: both(band('top', 4)),
      left: both(band('left', 10)), thinLeft: both(band('left', 9)),
      right: both(band('right', 10)), thinRight: both(band('right', 9)),
      nearlyBlack: both(band('bottom', 10, (x, y) => (x + y) % 7)), darkGray: both(band('bottom', 10, (x, y) => (x + y) % 8)),
      white: both(band('bottom', 10, () => 255)),
      allBlack: both(picture(() => 0)), darkPicture: both(picture((x, y) => (x * 7 + y * 3) % 30)),
    };
  });
  const yes = [true, true], no = [false, false];
  expect(results).toEqual({
    noise: no, bottom: yes, thinBottom: no, top: yes, thinTop: no, left: yes, thinLeft: no, right: yes, thinRight: no,
    nearlyBlack: [false, true], darkGray: no, white: [true, false], allBlack: yes, darkPicture: no,
  });
});

test('a broken-off TIFF is uploaded, marked and announced', async ({ page }) => {
  await upload(page, { 'broken.tif': scan(90), 'whole.tif': scan() });
  const notice = page.getByRole('status').filter({ hasText: 'Import finished' });
  await expect(notice).toContainText('Saved: 2 / 2');
  await expect(notice).toContainText('1 scan looks incomplete');
  await expect(page.locator('main .rk-tile').filter({ hasText: MARK })).toHaveCount(1);
  const photos = await stored(page);
  expect(photos.find(({ fileName }) => fileName === 'broken.jpg').needsRescan).toBe(true);
  expect(photos.find(({ fileName }) => fileName === 'whole.jpg').needsRescan).toBeUndefined();
  await page.waitForTimeout(4500); // other news is gone by now
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
});

test('the number of incomplete scans is said correctly in both languages', async ({ page }) => {
  await page.goto('/');
  const said = await page.evaluate(async () => {
    const { translations } = await import('/utils/translations.ts');
    return ['en', 'sk'].map(language => [1, 2, 4, 5, 22].map(translations[language].scansIncomplete));
  });
  expect(said).toEqual([
    ['1 scan looks incomplete', '2 scans look incomplete', '4 scans look incomplete', '5 scans look incomplete', '22 scans look incomplete'],
    ['1 sken vyzerá neúplne', '2 skeny vyzerajú neúplne', '4 skeny vyzerajú neúplne', '5 skenov vyzerá neúplne', '22 skenov vyzerá neúplne'],
  ]);
});

test('the mark is switched off for good', async ({ page }) => {
  await start(page, { a: true });
  await expect(tile(page, 'a')).toContainText(MARK);
  await tile(page, 'a').click();
  await expect(checkbox(page)).toBeChecked();
  await checkbox(page).uncheck();
  await expect.poll(async () => (await stored(page))[0].needsRescan).toBe(false);
  await page.goto('/');
  await expect(tile(page, 'a')).toBeVisible();
  await expect(tile(page, 'a')).not.toContainText(MARK);
  expect((await stored(page))[0].needsRescan).toBe(false);
  await tile(page, 'a').click();
  await expect(checkbox(page)).not.toBeChecked();
});

test('a better scan has the mark only when it breaks off too', async ({ page }) => {
  await start(page, { a: true, b: null });
  page.on('dialog', dialog => dialog.accept());
  const replace = async (id, buffer, apart = true) => {
    const before = (await stored(page)).find(photo => photo.id === id).originalRevision;
    await page.getByLabel('Add a better scan', { exact: true }).and(page.locator('input')).setInputFiles({ name: 'new.tif', mimeType: 'image/tiff', buffer });
    if (apart) await page.getByRole('button', { name: 'Keep the positions', exact: true }).click();
    const now = async () => (await stored(page)).find(photo => photo.id === id);
    await expect.poll(async () => (await now()).originalRevision).not.toBe(before);
    return (await now()).needsRescan;
  };
  await tile(page, 'a').click();
  expect(await replace('a', scan(90))).toBe(true);
  await expect(checkbox(page)).toBeChecked();
  expect(await replace('a', scan(), false)).toBeUndefined();
  await expect(checkbox(page)).not.toBeChecked();
  await page.goto('/');
  await tile(page, 'b').click();
  await expect(checkbox(page)).not.toBeChecked();
  expect(await replace('b', scan(90))).toBe(true); // it had no mark before
  await expect(checkbox(page)).toBeChecked();
});

test('another scan starts without the mark, the same one turned keeps it', async ({ page }) => {
  await start(page, { a: true, b: true });
  const marks = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const photos = await storageService.loadPhotos(), of = id => photos.find(photo => photo.id === id);
    return [await storageService.addScan(storageService.archiveKey(), of('a'), { dataUrl: of('a').originalUrl, fileName: 'better.png' }, null), await storageService.rotatePhoto(of('b'), 1)].map(photo => photo.needsRescan);
  });
  expect(marks).toEqual([undefined, true]);
});

test('the tile shows the mark only while editing', async ({ page }) => {
  await start(page, { a: true }, '?page=photos');
  await expect(tile(page, 'a')).toBeVisible();
  await expect(tile(page, 'a')).not.toContainText(MARK);
  await page.getByRole('switch').click();
  await expect(tile(page, 'a')).toContainText(MARK);
});

test('the filter shows marked photos only and the address keeps it', async ({ page }) => {
  await start(page, { a: true, b: false, c: null });
  await expect(tiles(page)).toHaveCount(3);
  await filter(page).click();
  await expect(tiles(page)).toHaveCount(1);
  await expect.poll(() => query(page)).toBe('?page=photos&edit&rescan');
  await page.goto('/?page=photos&rescan');
  await page.reload();
  await expect(tiles(page)).toHaveCount(1);
  await expect(tile(page, 'a')).toBeVisible();
  await expect(filter(page)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Reset all filters', exact: true }).click();
  await expect(tiles(page)).toHaveCount(3);
  await expect.poll(() => query(page)).toBe('?page=photos');
  // Documents share the toolbar, but have no such mark.
  await page.goto('/?page=documents&rescan');
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect.poll(() => query(page)).toBe('?page=documents');
  await expect(filter(page)).toHaveCount(0);
});

const marked = () => archive({ photos: { one: photo('one', { description: 'Garden', needsRescan: true }), two: photo('two', { description: 'Lake' }), three: photo('three', { description: 'Hill' }) } });

test('a relative sees nothing of it, and the address filters nothing', async ({ page }) => {
  await openCloudApp(page, { role: 'relative', data: marked() });
  await page.goto('/?page=photos&rescan');
  await expect(tiles(page)).toHaveCount(3);
  await page.waitForTimeout(500); // it must also stay
  await expect(tiles(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Reset all filters', exact: true })).toHaveCount(0);
  await expect(filter(page)).toHaveCount(0);
  await tile(page, 'one').click();
  await expect(page.getByRole('dialog', { name: 'Photo viewer', exact: true })).toBeVisible();
  await expect(checkbox(page)).toHaveCount(0);
  await expect(page.getByText(MARK)).toHaveCount(0);
});

test('an editor has the filter, the mark and the switch', async ({ page }) => {
  await openCloudApp(page, { role: 'editor', data: marked() });
  await page.goto('/?page=photos&edit&rescan');
  await expect(tiles(page)).toHaveCount(1);
  await expect(tile(page, 'one')).toContainText(MARK);
  await tile(page, 'one').click();
  await expect(checkbox(page)).toBeChecked();
});

const inSeries = () => archive({ photos: Object.fromEntries([['one', 'Garden', true], ['two', 'Lake', false], ['three', 'Hill']].map(([id, description, needsRescan]) =>
  [id, photo(id, { description, series: { id: 'trip', name: 'Trip' }, ...(needsRescan === undefined ? {} : { needsRescan }) })])) });
const series = page => page.locator('[data-series="trip"]:visible');

for (const [device, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 375, height: 812 }]])
  test(`a closed series has the mark of its photos while editing: ${device}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openCloudApp(page, { role: 'editor', data: inSeries() });
    await page.goto('/?page=photos');
    await expect(series(page)).toBeVisible();
    await expect(series(page)).not.toHaveAccessibleName(new RegExp(MARK));
    await expect(series(page).getByTitle(MARK, { exact: true })).toHaveCount(0);

    await page.goto('/?page=photos&edit');
    await expect(series(page)).toHaveAccessibleName(new RegExp(`^Trip, .*3, ${MARK}$`));
    const mark = series(page).getByTitle(MARK, { exact: true }), badges = series(page).locator('.rk-badges > *');
    await expect(mark).toBeVisible();
    await expect(badges).toHaveCount(2);
    const [one, two] = await badges.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    expect(one.right <= two.left || two.right <= one.left || one.bottom <= two.top || two.bottom <= one.top).toBe(true);
    const frame = await series(page).locator('.rk-frame').boundingBox();
    for (const { left, right, top } of [one, two]) expect([left >= frame.x, right <= frame.x + frame.width, top >= frame.y]).toEqual([true, true, true]);

    // The tile stands for the photos that the filters show, as its number does.
    await page.goto('/?page=photos&edit&q=Lake');
    await expect(series(page)).toHaveAccessibleName(/^Trip, .*1$/);
    await expect(mark).toHaveCount(0);
  });

test('a relative sees no mark on a closed series', async ({ page }) => {
  await openCloudApp(page, { role: 'relative', data: inSeries() });
  await page.goto('/?page=photos&edit');
  await expect(series(page)).toBeVisible();
  await expect(series(page)).not.toHaveAccessibleName(new RegExp(MARK));
  await expect(page.getByTitle(MARK, { exact: true })).toHaveCount(0);
});
