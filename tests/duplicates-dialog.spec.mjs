import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo as cloudPhoto } from './cloud-app.mjs';
import { PART, paintPhoto, savePainted } from './painted-photos.mjs';

const WHOLE = { x: 0, y: 0, width: 100, height: 100 };
const query = page => new URL(page.url()).search;
const at = (page, expected) => expect.poll(() => query(page)).toBe(expected);
const dialog = page => page.getByRole('dialog', { name: 'Same picture?', exact: true });
const open = page => page.getByRole('button', { name: /^Duplicates \(\d+\)$/ });
const action = (page, name) => dialog(page).getByRole('button', { name, exact: true });
const position = page => dialog(page).getByRole('status').first();
const cutouts = (page, scan) => dialog(page).getByRole('img', { name: `Enlarged faces, scan ${scan}`, exact: true }).locator('img');
const tile = (page, id) => page.locator(`[data-photo="${id}"]:visible`);
const stored = page => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.loadPhotos());

const revision = id => `${id}-1`;
/** What the background check saved in the cloud: `matches` as { id: similarity }. */
const check = (version, id, matches) => ({ version, originalRevision: revision(id), copy: { width: 1, height: 1, data: 'AA==' },
  matches: Object.entries(matches).map(([photoId, similarity]) => ({ photoId, similarity, originalRevision: revision(photoId), outer: 'first', frame: PART })) });
const versionOf = page => page.evaluate(async () => (await import('/utils/duplicateSearch.ts')).DUPLICATE_VERSION);

/** Fills the archive in this browser with a and b, c and d: two prints that were scanned twice each. `changes`: details by photo id; `checked`: false leaves the comparing to the app. */
const start = async (page, { address = '', changes = {}, faces = ['a'], checked = true, language = 'en', ids = ['a', 'b', 'c', 'd'], matches = { a: { b: 0.9 }, ...(ids.includes('c') ? { c: { d: 0.8 } } : {}) } } = {}) => {
  await page.goto('/');
  const photos = [];
  for (const [index, id] of ids.entries()) {
    const second = index % 2 === 1, painted = await paintPhoto(page, { seed: 5 + (index >> 1), size: second ? 700 : 900, part: second ? PART : WHOLE });
    photos.push({ id, fileName: `${id}.png`, originalUrl: painted.url, uploadDate: index + 1, description: `Photo ${id}`,
      ...(faces.includes(id) ? { faceRecognition: { modelId: 'test', faces: painted.faces } } : {}), ...changes[id] });
  }
  await savePainted(page, photos, checked && matches, language);
  await page.goto(`/${address}`);
};

test('the button counts pairs and is gone when none wait', async ({ page }) => {
  await start(page);
  await expect(open(page)).toHaveText(/Duplicates\s*\(2\)/);
  await open(page).click();
  await action(page, 'Separate shots').click();
  await expect(position(page)).toHaveText('1 of 1');
  await action(page, 'Separate shots').click();
  await expect(dialog(page)).toContainText('No photos are waiting to be compared.');
  await action(page, 'Close').first().click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(open(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
});

test('separate shots is remembered for everybody', async ({ page }) => {
  await start(page, { ids: ['a', 'b'] });
  await open(page).click();
  await action(page, 'Separate shots').click();
  await expect.poll(async () => (await stored(page)).flatMap(photo => photo.separateFrom ?? [])).toHaveLength(1);
  await page.goto('/');
  await expect(tile(page, 'a')).toBeVisible();
  await expect(open(page)).toHaveCount(0);
  const section = page.getByRole('region', { name: 'Separate shots', exact: true });
  for (const [id, other] of [['a', 'b'], ['b', 'a']]) {
    await page.goto(`/?photo=${id}&edit`);
    await expect(section.getByRole('listitem')).toHaveCount(1);
    await expect(section.getByRole('listitem')).toContainText(`Photo ${other}`);
  }
  await section.getByRole('button', { name: 'Compare again: Photo a', exact: true }).click();
  await expect(section.getByRole('listitem')).toHaveCount(0);
  await expect(section.getByRole('status')).toContainText('Duplicates');
  await page.goto('/?photo=a&edit');
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  await expect(section).toHaveCount(0);
  await page.goto('/');
  await expect(open(page)).toHaveText(/\(1\)/);
});

test.describe('a better scan', () => {
  const badge = (page, text = 'Added as a better scan') => dialog(page).getByText(text, { exact: true });
  // c and d are found by the check, a and b are different prints.
  const rescanned = { ids: ['c', 'd', 'a', 'x', 'b'], changes: { b: { rescanOf: 'a' } }, matches: { c: { d: 0.9 } } };

  test('stands first and is counted, also when the check found nothing', async ({ page }) => {
    await start(page, rescanned);
    await expect(open(page)).toHaveText(/\(2\)/);
    await open(page).click();
    await expect(position(page)).toHaveText('1 of 2');
    for (const id of ['a', 'b']) await expect(dialog(page).getByRole('img', { name: `Photo ${id}`, exact: true })).toBeVisible();
    await expect(badge(page)).toBeVisible();
    // The pictures are enlarged together, though not at the same spot.
    await dialog(page).getByRole('button', { name: 'Zoom in', exact: true }).click();
    const wide = id => dialog(page).getByRole('img', { name: `Photo ${id}`, exact: true }).evaluate(image => image.getBoundingClientRect().width / image.offsetWidth);
    for (const id of ['a', 'b']) await expect.poll(() => wide(id)).toBeGreaterThan(1.4);
    await action(page, 'Later').click();
    await expect(dialog(page).getByRole('img', { name: 'Photo c', exact: true })).toBeVisible();
    await expect(badge(page)).toHaveCount(0);
  });

  test('separate shots ends the pair for good', async ({ page }) => {
    await start(page, rescanned);
    await open(page).click();
    await action(page, 'Separate shots').click();
    await expect(position(page)).toHaveText('1 of 1');
    await expect(dialog(page).getByRole('img', { name: 'Photo c', exact: true })).toBeVisible();
    await page.goto('/');
    await expect(open(page)).toHaveText(/\(1\)/);
  });

  test('that the check found, too, is one pair before a more similar one', async ({ page }) => {
    await start(page, { changes: { d: { rescanOf: 'c' } }, language: 'sk' });
    await page.getByRole('button', { name: 'Duplikáty (2)', exact: true }).click();
    const own = page.getByRole('dialog', { name: 'Je to tá istá fotografia?', exact: true });
    await expect(own.getByRole('img', { name: 'Photo c', exact: true })).toBeVisible();
    await expect(own.getByText('Pridané ako lepší sken', { exact: true })).toBeVisible();
  });

  test('that the check has not compared yet is lined up when it is shown', async ({ page }) => {
    await start(page, { ids: ['a', 'b'], changes: { b: { rescanOf: 'a' } }, checked: false });
    await open(page).click();
    await expect(cutouts(page, 'B')).toHaveCount(4, { timeout: 15000 });
  });
});

test('later goes on and keeps the pair', async ({ page }) => {
  await start(page);
  await open(page).click();
  await expect(position(page)).toHaveText('1 of 2');
  await expect(dialog(page).getByRole('img', { name: 'Photo a', exact: true })).toBeVisible();
  await action(page, 'Later').click();
  await expect(position(page)).toHaveText('2 of 2');
  await expect(dialog(page).getByRole('img', { name: 'Photo c', exact: true })).toBeVisible();
  await page.reload();
  await expect(position(page)).toHaveText('1 of 2');
  await expect(dialog(page).getByRole('img', { name: 'Photo a', exact: true })).toBeVisible();
  await action(page, 'Later').click();
  await action(page, 'Later').click();
  await expect(dialog(page)).toContainText('2 pairs are left for later.');
  expect((await stored(page)).flatMap(photo => photo.separateFrom ?? [])).toEqual([]);
});

test('a double click decides about one pair only', async ({ page }) => {
  await start(page);
  await open(page).click();
  await action(page, 'Separate shots').dblclick();
  await expect(position(page)).toHaveText('1 of 1');
  await page.waitForTimeout(300);
  await expect(position(page)).toHaveText('1 of 1');
});

test('faces are cut from the same spots', async ({ page }) => {
  await start(page, { faces: ['a'] });
  await open(page).click();
  await expect(cutouts(page, 'A')).toHaveCount(4);
  await expect(cutouts(page, 'B')).toHaveCount(4);
  await action(page, 'Later').click();
  await expect(position(page)).toHaveText('2 of 2');
  await expect(cutouts(page, 'A')).toHaveCount(0);
  await expect(dialog(page).getByRole('img', { name: /^Enlarged faces/ })).toHaveCount(0);
});

test('a face found on both scans is one spot, and the 6 largest are shown', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async PART => {
    const { faceSpots } = await import('/utils/scanPlacement.ts');
    const face = (x, y, side = 10) => ({ x, y, width: side, height: side });
    const inPart = ({ x, y, width, height }) => ({ x: (x - PART.x) / PART.width * 100, y: (y - PART.y) / PART.height * 100, width: width / PART.width * 100, height: height / PART.height * 100 });
    const match = { similarity: 0.9, outer: 'first', frame: PART }, spots = (first, second, by = match) => faceSpots(first, second, by);
    const round = list => list.map(({ first, second }) => [first, second].map(box => Object.values(box).map(Math.round)));
    return {
      both: spots([face(20, 20)], [inPart(face(21, 20))]).length,
      neighbours: spots([face(20, 20)], [inPart(face(32, 20))]).length,
      outside: spots([face(0, 0, 4)], []).length,
      largest: spots(Array.from({ length: 8 }, (_, index) => face(10 * index + 8, 40, index + 1)), []).map(({ first }) => first.width),
      placed: round(spots([face(20, 20)], [])),
      turned: round(spots([{ x: 10, y: 20, width: 10, height: 20 }], [], { similarity: 1, outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100, turns: 1 } })),
    };
  }, PART);
  expect(result).toEqual({ both: 1, neighbours: 2, outside: 0, largest: [3, 4, 5, 6, 7, 8], placed: [[[20, 20, 10, 10], [16, 14, 11, 12]]], turned: [[[10, 20, 10, 20], [60, 10, 20, 10]]] });
});

test('both pictures are enlarged at the same spot', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page, { faces: [] });
  await open(page).click();
  const pictures = ['a', 'b'].map(id => dialog(page).getByRole('img', { name: `Photo ${id}`, exact: true }));
  await expect(dialog(page)).toContainText('900 × 620');
  await expect(dialog(page)).toContainText(/700 × \d{3}/);
  /** The part of the print, in percent, in the middle of a stage. */
  const middles = () => Promise.all(pictures.map(picture => picture.evaluate(image => {
    const stage = image.closest('[data-testid=photo-stage]').getBoundingClientRect(), box = image.getBoundingClientRect();
    return { x: (stage.left + stage.width / 2 - box.left) / box.width * 100, y: (stage.top + stage.height / 2 - box.top) / box.height * 100, zoom: box.width / stage.width };
  })));
  const same = async () => { const [a, b] = await middles(); expect(Math.abs(PART.x + b.x / 100 * PART.width - a.x)).toBeLessThan(1); expect(Math.abs(PART.y + b.y / 100 * PART.height - a.y)).toBeLessThan(1); return a; };
  await dialog(page).getByRole('button', { name: 'Zoom in', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: 'Show the whole photo' })).toHaveCount(1);
  const drag = async (index, x, y) => {
    const box = await dialog(page).getByTestId('photo-stage').nth(index).boundingBox(), from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + x / 2, from.y + y / 2, { steps: 3 }); await page.mouse.move(from.x + x, from.y + y, { steps: 3 }); await page.mouse.up();
    await page.waitForTimeout(300); // the pictures settle
  };
  await drag(0, 70, 40);
  const first = await same();
  expect(first.x).toBeLessThan(48);
  await drag(1, -110, -50); // the other picture leads just as well
  const second = await same();
  expect(second.x).toBeGreaterThan(first.x + 5);
  // The next pair starts whole again.
  await action(page, 'Later').click();
  await expect(dialog(page).getByRole('button', { name: 'Show the whole photo' })).toHaveCount(0);
});

test('a scan that cannot be loaded is said, and the pair can still be decided', async ({ page }) => {
  await start(page, { changes: { b: { originalUrl: '/missing/scan.jpg', thumbnailUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', thumbnailSource: 'original' } } });
  await open(page).click();
  await expect(dialog(page)).toContainText('This scan could not be loaded.');
  await action(page, 'Separate shots').click();
  await expect(position(page)).toHaveText('1 of 1');
});

test('a decision that could not be saved is said, and the pair comes next', async ({ page }) => {
  await start(page);
  await open(page).click();
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); const save = storageService.changePhoto; storageService.changePhoto = async () => { throw new Error('offline'); }; window.repair = () => { storageService.changePhoto = save; }; });
  await action(page, 'Separate shots').click();
  await expect(dialog(page).getByRole('alert')).toContainText('could not be saved');
  await expect(position(page)).toHaveText('1 of 2');
  await page.evaluate(() => window.repair());
  await action(page, 'Separate shots').click();
  await expect(position(page)).toHaveText('1 of 1');
  await expect(dialog(page).getByRole('alert')).toContainText('Check the connection');
  await action(page, 'Separate shots').click();
  await expect(dialog(page)).toContainText('No photos are waiting');
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
});

test('Back closes the dialog, Forward and a reload open it', async ({ page }) => {
  await start(page);
  await open(page).click();
  await at(page, '?page=photos&edit&duplicates');
  await page.goBack();
  await at(page, '');
  await expect(dialog(page)).toHaveCount(0);
  await expect(open(page)).toBeFocused();
  await page.goForward();
  await expect(dialog(page)).toBeVisible();
  await page.reload();
  await expect(position(page)).toHaveText('1 of 2');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await at(page, '');
  await page.goto('/?page=photos&duplicates');
  await expect(dialog(page)).toBeVisible();
  await page.waitForTimeout(500); // it must also stay
  await expect(dialog(page)).toBeVisible();
  expect(query(page)).toBe('?page=photos&duplicates');
});

test('on a phone the pictures are one above the other, without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, { changes: { b: { dateOfPhoto: '1967-01-21', location: 'The garden behind the old house at the end of the village' } } });
  await open(page).click();
  await expect(cutouts(page, 'B')).toHaveCount(4);
  const [first, second] = await Promise.all(['a', 'b'].map(id => dialog(page).getByRole('img', { name: `Photo ${id}`, exact: true }).boundingBox()));
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(await dialog(page).evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  for (const name of ['Separate shots', 'Later']) await expect(action(page, name)).toBeInViewport({ ratio: 1 });
  // A long place does not push the sizes under the buttons.
  const size = await dialog(page).getByText(/^700 × \d+$/).boundingBox(), button = await action(page, 'Later').boundingBox();
  expect(size.y + size.height).toBeLessThanOrEqual(button.y);
});

test('on a phone the button leaves the title alone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await start(page, { language: 'sk' });
  const button = await page.getByRole('button', { name: 'Duplikáty (2)', exact: true }).boundingBox(), title = await page.locator('.rk-titleband').boundingBox();
  expect(button.y).toBeGreaterThanOrEqual(title.y + title.height);
  expect((await page.locator('.rk-gallery .sticky').boundingBox()).height).toBeLessThan(125); // two rows, as without it
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('the texts fit the number in both languages', async ({ page }) => {
  await page.goto('/');
  const said = await page.evaluate(async () => {
    const { translations } = await import('/utils/translations.ts'), { duplicateTranslations } = await import('/utils/duplicateTranslations.ts');
    return ['en', 'sk'].map(language => [1, 2, 5].map(count => [translations[language].duplicatesFound(count), duplicateTranslations[language].people(count), duplicateTranslations[language].leftForLater(count)]));
  });
  expect(said).toEqual([
    [['1 new photo looks like one you already have', '1 person', '1 pair is left for later.'], ['2 new photos look like ones you already have', '2 people', '2 pairs are left for later.'], ['5 new photos look like ones you already have', '5 people', '5 pairs are left for later.']],
    [['1 nová fotografia sa podobá na fotografiu, ktorú už máte', '1 osoba', '1 dvojica zostáva na neskôr.'], ['2 nové fotografie sa podobajú na fotografie, ktoré už máte', '2 osoby', '2 dvojice zostávajú na neskôr.'], ['5 nových fotografií sa podobá na fotografie, ktoré už máte', '5 osôb', '5 dvojíc zostáva na neskôr.']],
  ]);
});

test('the notice after an upload', async ({ page }) => {
  test.setTimeout(150000);
  // c and d wait too: the notice is not about them.
  await start(page, { faces: [], checked: false });
  await page.evaluate(() => localStorage.setItem('ancestry-lens-duplicates-paused', 'false'));
  await page.reload();
  await expect(open(page)).toHaveText(/\(2\)/, { timeout: 60000 });
  const again = await paintPhoto(page, { seed: 5, size: 800, part: { x: 4, y: 3, width: 92, height: 94 } }), other = await paintPhoto(page, { seed: 99, people: 2, warm: false });
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(Object.entries({ again, other }).map(([name, { url }]) => ({ name: `${name}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(url.split(',')[1], 'base64') })));
  const notice = page.getByRole('status').filter({ hasText: 'looks like one you already have' });
  await expect(notice).toContainText('1 new photo looks like one you already have', { timeout: 60000 });
  await notice.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(position(page)).toHaveText(/^1 of [12]$/); // it is like a and like b
  const total = Number((await position(page).textContent()).split(' of ')[1]);
  for (let index = 0; index < total; index++) {
    await expect(position(page)).toHaveText(`${index + 1} of ${total}`);
    await expect(dialog(page).getByRole('img', { name: 'again.jpg', exact: true })).toBeVisible();
    await action(page, 'Later').click();
  }
  await expect(dialog(page)).toContainText('left for later');
  await page.reload();
  await expect(dialog(page)).toBeVisible();
  await expect(notice).toHaveCount(0); // it is about this visit
});

test('the notice still comes when the photos could not be loaded right after the upload, and when another new photo is deleted', async ({ page }) => {
  test.setTimeout(150000);
  await start(page, { faces: [], checked: false, ids: ['a'] });
  await page.evaluate(() => localStorage.setItem('ancestry-lens-duplicates-paused', 'false'));
  await page.reload();
  await expect(tile(page, 'a')).toBeVisible();
  const again = await paintPhoto(page, { seed: 5, size: 800, part: PART }), other = await paintPhoto(page, { seed: 99, people: 2, warm: false });
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), load = storageService.loadPhotos;
    storageService.loadPhotos = async () => { storageService.loadPhotos = load; throw new Error('offline'); };
  });
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(Object.entries({ again, other }).map(([name, { url }]) => ({ name: `${name}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(url.split(',')[1], 'base64') })));
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  const notice = page.getByRole('status').filter({ hasText: '1 new photo looks like one you already have' });
  await expect(notice).toBeVisible({ timeout: 60000 });
  const id = (await stored(page)).find(photo => photo.fileName === 'other.jpg').id;
  await tile(page, id).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await expect.poll(async () => (await stored(page)).length).toBe(2);
  await page.waitForTimeout(300);
  await expect(notice).toBeVisible();
});

test.describe('in the cloud', () => {
  /** Records of the pairs one and two, three and four, with their search data in a collection of its own. */
  const paired = async (page, { changes = {}, originals = {} } = {}) => {
    await page.goto('/');
    const version = await versionOf(page), ids = ['one', 'two', 'three', 'four'], photos = {}, photoIndexes = {};
    for (const [index, id] of ids.entries()) {
      const { url } = await paintPhoto(page, { seed: 5 + (index >> 1), size: 300, part: index % 2 ? PART : WHOLE });
      photos[id] = cloudPhoto(id, { description: `Photo ${id}`, thumbnailUrl: url, originalUrl: originals[id] ?? url, originalRevision: revision(id), ...changes[id] });
      photoIndexes[id] = { duplicateCheck: check(version, id, { one: { two: 0.9 }, three: { four: 0.8 } }[id] ?? {}) };
    }
    return archive({ photos, photoIndexes });
  };

  test('an editor cannot join', async ({ page }) => {
    const data = await paired(page), { records } = await openCloudApp(page, { role: 'editor', data });
    await open(page).click();
    await expect(action(page, 'Same picture')).toBeDisabled();
    await expect(action(page, 'Same picture')).toHaveAccessibleDescription('Only the owner can join photos');
    // Another person decided something about the same photo meanwhile: both decisions stay, and nothing else changes.
    records.photos.one.separateFrom = ['other'];
    const before = structuredClone(records.photos.one);
    await action(page, 'Separate shots').click();
    await expect.poll(() => records.photos.one.separateFrom).toEqual(['other', 'two']);
    expect(records.photos.one).toEqual({ ...before, separateFrom: ['other', 'two'], changedBy: 'anna@example.invalid', changedVia: 'app' });
    await expect(position(page)).toHaveText('1 of 1');
  });

  test('the owner is not told that only the owner can join', async ({ page }) => {
    await openCloudApp(page, { role: 'owner', data: await paired(page) });
    await open(page).click();
    await expect(action(page, 'Same picture')).toBeVisible();
    await expect(dialog(page)).not.toContainText('Only the owner');
  });

  test('a relative sees nothing of it, and the address opens the gallery', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: await paired(page, { changes: { three: { rescanOf: 'one' } } }) });
    await expect(open(page)).toHaveCount(0);
    await page.goto('/?page=photos&duplicates');
    await expect(tile(page, 'one')).toBeVisible();
    await page.waitForTimeout(500); // it must also stay away
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(query(page)).not.toContain('duplicates');
  });

  test('a pair whose photo was deleted meanwhile is skipped', async ({ page }) => {
    const { records } = await openCloudApp(page, { data: await paired(page) });
    await expect(open(page)).toHaveText(/\(2\)/);
    // A pair that comes up is read again. Photos deleted before that is done would be noticed by it.
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts'), refresh = storageService.refreshPhoto;
      window.read = [];
      storageService.refreshPhoto = async id => { try { return await refresh.call(storageService, id); } finally { window.read.push(id); } };
    });
    delete records.photos.two;
    await open(page).click();
    await expect(position(page)).toHaveText('1 of 1');
    await expect(dialog(page).getByRole('img', { name: 'Photo three', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => ['three', 'four'].every(id => window.read.includes(id)))).toBe(true);
    // While the pair is on screen: the decision finds out.
    delete records.photos.three;
    await action(page, 'Separate shots').click();
    await expect(dialog(page)).toContainText('No photos are waiting to be compared.');
    expect(records.photos.four.separateFrom).toBeUndefined();
    expect(records.photos.three).toBeUndefined();
  });

  test('a pair that somebody else decided about meanwhile is skipped', async ({ page }) => {
    const { records } = await openCloudApp(page, { data: await paired(page) });
    await expect(open(page)).toHaveText(/\(2\)/);
    records.photos.two.separateFrom = ['one'];
    await open(page).click();
    await expect(position(page)).toHaveText('1 of 1');
    await expect(dialog(page).getByRole('img', { name: 'Photo three', exact: true })).toBeVisible();
  });

  test('a better scan is there for an editor, once the search data is loaded', async ({ page }) => {
    const { server } = await openCloudApp(page, { role: 'editor', data: await paired(page, { changes: { three: { rescanOf: 'one' } } }) });
    await expect(open(page)).toHaveText(/\(3\)/);
    server.deniedLists.push('photoIndexes');
    await page.goto('/?page=photos&duplicates');
    await expect(dialog(page).getByText('Added as a better scan', { exact: true })).toBeVisible(); // the others are not known then
    await expect(position(page)).toHaveText('1 of 1');
  });

  test('comparing again takes back one decision and keeps what others added meanwhile', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: await paired(page, { changes: { one: { separateFrom: ['two'] } } }) });
    await expect(open(page)).toHaveText(/\(1\)/);
    await tile(page, 'one').click();
    const again = page.getByRole('button', { name: 'Compare again: Photo two', exact: true });
    await expect(again).toBeVisible();
    records.photos.one.separateFrom = ['two', 'other'];
    const before = structuredClone(records.photos.one);
    await again.click();
    await expect.poll(() => records.photos.one.separateFrom).toEqual(['other']);
    expect(records.photos.one).toEqual({ ...before, separateFrom: ['other'], changedBy: 'anna@example.invalid', changedVia: 'app' });
    expect(records.photos.two.separateFrom).toBeUndefined();
  });

  test('a separate shot without a small picture gets a placeholder, not its original', async ({ page }) => {
    await page.route('**/scans/two.jpg', route => route.fulfill({ status: 404 })); // so no small picture can be made of it either
    await openCloudApp(page, { role: 'editor', data: await paired(page, { originals: { two: '/scans/two.jpg' }, changes: { one: { separateFrom: ['two'] }, two: { thumbnailUrl: '' } } }) });
    await tile(page, 'one').click();
    const item = page.getByRole('region', { name: 'Separate shots', exact: true }).getByRole('listitem');
    await expect(item).toContainText('Photo two');
    await expect(item.locator('img')).toHaveCount(0);
  });

  test('the address waits for the search data', async ({ page }) => {
    const { server } = await openCloudApp(page, { data: await paired(page) });
    server.deniedLists.push('photoIndexes');
    await page.goto('/?page=photos&duplicates');
    await expect(dialog(page)).toContainText('could not be loaded');
    await expect(dialog(page)).not.toContainText('No photos are waiting');
    server.deniedLists.pop();
    // Seen from inside the page: what the dialog said before the pair came.
    await page.addInitScript(() => { window.said = []; new MutationObserver(() => { const text = document.querySelector('dialog')?.textContent; if (text) window.said.push(text); }).observe(document, { childList: true, subtree: true, characterData: true }); });
    await page.goto('/?page=photos&duplicates');
    await expect(position(page)).toHaveText('1 of 2');
    expect((await page.evaluate(() => window.said)).filter(text => text.includes('No photos are waiting'))).toEqual([]);
    expect(query(page)).toBe('?page=photos&duplicates');
  });

  test('only the originals of the pair on screen are loaded', async ({ page }) => {
    const asked = [], originals = Object.fromEntries(['one', 'two', 'three', 'four'].map(id => [id, `/scans/${id}.jpg`]));
    const body = Buffer.from((await (await page.goto('/'), paintPhoto(page, { size: 1200 }))).url.split(',')[1], 'base64');
    await page.route('**/scans/*.jpg', route => { asked.push(route.request().url().match(/scans\/(\w+)/)[1]); return route.fulfill({ contentType: 'image/jpeg', body }); });
    await openCloudApp(page, { data: await paired(page, { originals }) });
    await expect(open(page)).toHaveText(/\(2\)/);
    expect(asked).toEqual([]);
    await open(page).click();
    await expect(dialog(page).getByText(/1200 × \d+/)).toHaveCount(2);
    expect([...new Set(asked)].sort()).toEqual(['one', 'two']);
    await action(page, 'Later').click();
    await expect.poll(() => [...new Set(asked)].sort()).toEqual(['four', 'one', 'three', 'two']);
  });
});

for (const language of ['en', 'sk']) test(`the title band and the toolbar stay in one row at 1280 px (${language})`, async ({ page }) => {
  await page.setViewportSize({ width: 1272, height: 800 }); // 8 px are for the scrollbar, which tests do not show
  await start(page, { language, changes: { a: { needsRescan: true, unconfirmed: { date: true }, dateOfPhoto: '1950' } }, address: '?page=photos&edit&from=1900&rescan' });
  await expect(page.getByRole('button', { name: /^(Duplicates|Duplikáty) \(2\)$/ })).toBeVisible();
  await expect(tile(page, 'a')).toBeVisible();
  expect((await page.locator('.rk-gallery .sticky').boundingBox()).height).toBeLessThan(70);
  expect((await page.locator('.rk-titleband').boundingBox()).height).toBeLessThan(90);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
