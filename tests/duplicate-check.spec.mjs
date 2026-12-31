import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo } from './cloud-app.mjs';
import { paintPhoto, savePainted } from './painted-photos.mjs';

const DAY = 86_400_000;
const CHECKED_FROM = Date.UTC(2026, 11, 29); // photos uploaded before are not marked
const PAUSED = 'ancestry-lens-duplicates-paused';
const jobs = page => page.getByRole('dialog', { name: 'Jobs', exact: true });
const section = page => jobs(page).getByRole('region', { name: 'Duplicate photos', exact: true });
const openJobs = async page => { await page.locator('header').getByRole('button', { name: 'Jobs', exact: true }).click(); return section(page); };

/** Notes what the check asks its worker for. With `reads` in the session storage, later pictures are never answered. */
const watch = page => page.addInitScript(() => {
  window.asked = [];
  const NativeWorker = window.Worker, limit = Number(sessionStorage.getItem('reads') ?? Infinity);
  window.Worker = class extends NativeWorker {
    constructor(url, options) { super(url, options); this.duplicates = String(url).includes('duplicates.worker'); }
    postMessage(message, ...rest) {
      if (this.duplicates) {
        window.asked.push(message);
        if (message.type === 'read' && window.asked.filter(({ type }) => type === 'read').length > limit) return;
      }
      super.postMessage(message, ...rest);
    }
  };
});
const asked = (page, type) => page.evaluate(type => window.asked.filter(message => message.type === type), type);
const enable = page => page.addInitScript(name => { if (!sessionStorage.getItem('started')) { sessionStorage.setItem('started', '1'); localStorage.setItem(name, 'false'); } }, PAUSED);

/** A picture of random rectangles, the same for the same seed. `cut`: this part of the left side is missing. `band`: a strip of this colour at the bottom. */
const paint = (page, options) => page.evaluate(({ seed, cut = 0, band, type = 'image/png' }) => {
  seed *= 7919;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const canvas = Object.assign(document.createElement('canvas'), { width: 640 * (1 - cut), height: 480 }), context = canvas.getContext('2d');
  context.translate(-640 * cut, 0);
  context.fillStyle = '#666'; context.fillRect(0, 0, 640, 480);
  for (let index = 0; index < 60; index++) {
    const shade = Math.round(30 + random() * 190);
    context.fillStyle = `rgb(${shade},${shade},${shade})`;
    context.fillRect(random() * 640 - 40, random() * 480 - 40, 20 + random() * 150, 20 + random() * 150);
  }
  if (band) { context.fillStyle = band; context.fillRect(0, 380, 640, 100); }
  return canvas.toDataURL(type);
}, options);

const stored = page => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.loadPhotos());
/** Fills the archive, which is in this browser, and opens it with the check switched on. */
const start = async (page, pictures) => {
  await watch(page);
  await page.goto('/');
  const photos = [];
  for (const [index, { id = `p${index}`, uploadDate = index + 1, needsRescan, ...picture }] of pictures.entries()) {
    photos.push({ id, fileName: `${id}.png`, originalUrl: await paint(page, picture), uploadDate, description: `Photo ${id}`, people: ['Anna'], tags: ['family'], faceTags: [], dateOfPhoto: '1950', isRestoring: false,
      ...(needsRescan === undefined ? {} : { needsRescan }) });
  }
  await page.evaluate(async ({ photos, name }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    for (const photo of photos) await storageService.savePhoto(photo);
    localStorage.setItem(name, 'false');
  }, { photos, name: PAUSED });
  await page.reload();
};
/** Two scans of picture 1, the second of them cropped, and four other pictures. */
const SIX = [{ seed: 1 }, { seed: 2 }, { seed: 3 }, { seed: 4 }, { seed: 5 }, { seed: 1, cut: 0.12 }];
const finished = (page, count) => expect.poll(async () => (await stored(page)).filter(({ duplicateCheck }) => duplicateCheck?.matches).length, { timeout: 60000 }).toBe(count);
const pairs = page => page.evaluate(async () => {
  const { waitingPairs } = await import('/utils/duplicatePairs.ts'), { storageService } = await import('/services/storageService.ts');
  return waitingPairs(await storageService.loadPhotos()).map(({ first, second, match }) => ({ ids: [first.id, second.id].sort(), similarity: match.similarity }));
});

test('pairs', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { waitingPairs, currentPhotoId } = await import('/utils/duplicatePairs.ts'), { DUPLICATE_VERSION } = await import('/utils/duplicateSearch.ts');
    const frame = { x: 0, y: 0, width: 100, height: 100 };
    const match = (photoId, similarity = 0.8, originalRevision = `${photoId}-1`) => ({ photoId, similarity, originalRevision, outer: 'first', frame });
    const photo = (id, matches, extra = {}, index = {}) => ({ id, originalRevision: `${id}-1`, ...extra,
      duplicateCheck: { version: DUPLICATE_VERSION, originalRevision: `${id}-1`, copy: { width: 1, height: 1, data: 'AA==' }, matches, ...index } });
    const found = photos => waitingPairs(photos).map(({ first, second, match }) => `${first.id}-${second.id} ${match.similarity}`);
    return {
      waiting: found([photo('a', [match('b')]), photo('b', [])]),
      both: found([photo('a', [match('b', 0.7)]), photo('b', [match('a', 0.9)]), photo('c', [match('a', 0.95)])]),
      low: found([photo('a', [match('b', 0.54)]), photo('b', [])]),
      limit: found([photo('a', [match('b', 0.55)]), photo('b', [])]),
      'other scan of the second': found([photo('a', [match('b', 0.8, 'b-0')]), photo('b', [])]),
      'other scan of the first': found([photo('a', [match('b')], { originalRevision: 'a-2' }), photo('b', [])]),
      'older method': found([photo('a', [match('b')], {}, { version: 0 }), photo('b', [])]),
      missing: found([photo('a', [match('b')])]),
      unchecked: found([photo('a', undefined), photo('b', undefined)]),
      separate: found([photo('a', [match('b')], { separateFrom: ['b'] }), photo('b', [])]),
      'separate, written on the other one': found([photo('a', [match('b')]), photo('b', [], { separateFrom: ['a'] })]),
      'separate from one that was joined into the other': found([photo('a', [match('b')], { separateFrom: ['old'] }), photo('b', [], { mergedIds: ['old'] })]),
      ids: ['old', 'b', 'a', 'gone'].map(currentPhotoId([photo('a', [], { mergedIds: ['b'] }), photo('b', [], { mergedIds: ['old'] })])),
    };
  });
  const { waiting, both, limit, ids, ...leftOut } = result;
  expect(waiting).toEqual(['a-b 0.8']);
  expect(both).toEqual(['c-a 0.95', 'b-a 0.9']); // the most similar first
  expect(limit).toEqual(['a-b 0.55']);
  for (const [why, found] of Object.entries(leftOut)) expect(found, why).toEqual([]);
  expect(ids).toEqual(['b', 'b', 'a', 'gone']); // b is still there, so joining it was not finished
});

test('a better scan makes a pair of its own, first, with or without a match', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { waitingPairs } = await import('/utils/duplicatePairs.ts'), { DUPLICATE_VERSION } = await import('/utils/duplicateSearch.ts');
    const frame = { x: 1, y: 2, width: 90, height: 90 };
    const match = (photoId, similarity = 0.8) => ({ photoId, similarity, originalRevision: `${photoId}-1`, outer: 'first', frame });
    const photo = (id, extra = {}, matches) => ({ id, originalRevision: `${id}-1`, ...extra,
      ...(matches ? { duplicateCheck: { version: DUPLICATE_VERSION, originalRevision: `${id}-1`, copy: { width: 1, height: 1, data: 'AA==' }, matches } } : {}) });
    const found = photos => waitingPairs(photos).map(({ first, second, match, rescan }) => [`${first.id}-${second.id}`, match && `${match.similarity} ${match.outer}`, rescan]);
    return {
      alone: found([photo('new', { rescanOf: 'old' }), photo('old')]),
      'before the others': found([photo('a', {}, [match('b', 0.9)]), photo('b'), photo('new', { rescanOf: 'old' }), photo('old')]),
      'found from the old one': found([photo('new', { rescanOf: 'old' }), photo('old', {}, [match('new')])]),
      'found from the new one': found([photo('new', { rescanOf: 'old' }, [match('old')]), photo('old')]),
      'joined since': found([photo('new', { rescanOf: 'old' }), photo('kept', { mergedIds: ['old'] })]),
      unfinished: found([photo('new', { rescanOf: 'old' }), photo('old'), photo('kept', { mergedIds: ['gone', 'other'] }), photo('other')]),
      'unfinished, of a better scan': found([photo('kept', { mergedIds: ['new'] }), photo('new', { rescanOf: 'kept' })]),
      'unfinished, and found': found([photo('kept', { mergedIds: ['other'] }, [match('other')]), photo('other')]),
      'unfinished, and found from the other one': found([photo('kept', { mergedIds: ['other'] }), photo('other', {}, [match('kept')])]),
      two: found([photo('new', { rescanOf: 'old' }), photo('newer', { rescanOf: 'old' }), photo('old')]).map(([pair]) => pair),
      none: {
        gone: found([photo('new', { rescanOf: 'old' })]),
        'unfinished, but separate': found([photo('kept', { mergedIds: ['other'], separateFrom: ['other'] }), photo('other')]),
        separate: found([photo('new', { rescanOf: 'old', separateFrom: ['old'] }), photo('old')]),
        'separate, written on the other one': found([photo('new', { rescanOf: 'old' }), photo('kept', { mergedIds: ['old'], separateFrom: ['new'] })]),
        itself: found([photo('new', { rescanOf: 'old', mergedIds: ['old'] })]),
        'its own id': found([photo('new', { rescanOf: 'new' })]),
      },
    };
  });
  const { none, ...pairs } = result;
  expect(pairs).toEqual({
    alone: [['old-new', null, true]],
    'before the others': [['old-new', null, true], ['a-b', '0.9 first', undefined]],
    'found from the old one': [['old-new', '0.8 first', true]],
    'found from the new one': [['old-new', '0.8 second', true]], // the better scan is always the second
    'joined since': [['kept-new', null, true]],
    unfinished: [['other-kept', null, undefined], ['old-new', null, true]], // to be finished before anything else
    'unfinished, of a better scan': [['kept-new', null, true]],
    'unfinished, and found': [['kept-other', '0.8 first', undefined]], // the sides on screen stay as the check has them
    'unfinished, and found from the other one': [['other-kept', '0.8 first', undefined]],
    two: ['old-new', 'old-newer'],
  });
  for (const [why, found] of Object.entries(none)) expect(found, why).toEqual([]);
});

test('the check finds a second scan and saves what it found', async ({ page }) => {
  test.setTimeout(120000);
  await start(page, SIX);
  await finished(page, 6);
  expect((await pairs(page)).map(({ ids }) => ids)).toEqual([['p0', 'p5']]);
  expect(await asked(page, 'read')).toHaveLength(6);
  const photos = await stored(page);
  for (const { originalRevision, duplicateCheck } of photos) {
    expect(duplicateCheck).toMatchObject({ originalRevision, copy: { data: expect.any(String) } });
    for (const { similarity } of duplicateCheck.matches) expect(similarity).toBeGreaterThanOrEqual(0.55);
  }
  await page.reload();
  await expect((await openJobs(page)).getByRole('status')).toContainText(/6\s*\/\s*6/);
  expect(await page.evaluate(() => window.asked)).toEqual([]);

  // Closed before the second one was compared: what was saved with the first one is used.
  const [first, second] = ['p0', 'p5'].map(id => photos.find(photo => photo.id === id));
  await page.evaluate(async id => {
    const { storageService } = await import('/services/storageService.ts');
    const photo = (await storageService.loadPhotos()).find(photo => photo.id === id), { matches, ...check } = photo.duplicateCheck;
    await storageService.saveDuplicateCheck(photo, null); // over a finished one, the copy alone would change nothing
    await storageService.saveDuplicateCheck(photo, check);
  }, second.id);
  await page.reload();
  await finished(page, 6);
  expect((await asked(page, 'match')).map(({ second }) => second)).not.toContain(first.thumbnailUrl);
  const [match] = second.duplicateCheck.matches;
  expect((await stored(page)).find(({ id }) => id === second.id).duplicateCheck.matches).toEqual([match]);
  expect(first.duplicateCheck.matches).toMatchObject([{ similarity: match.similarity, frame: match.frame, outer: match.outer === 'first' ? 'second' : 'first' }]);
});

test('a new upload is compared with the archive, not the archive with itself', async ({ page }) => {
  test.setTimeout(180000);
  await start(page, [{ seed: 1 }, { seed: 1, cut: 0.05 }, { seed: 1, cut: 0.1 }, { seed: 1, cut: 0.15 }, { seed: 2 }]);
  await finished(page, 5);
  // What was measured from one photo is not measured again from the other.
  const first = (await asked(page, 'match')).map(({ first, second }) => [first, second].sort().join('\n'));
  expect(first).toHaveLength(6);
  expect(new Set(first).size).toBe(6);
  expect(await pairs(page)).toHaveLength(6);

  await page.evaluate(() => { window.asked = []; });
  const source = await paint(page, { seed: 1, cut: 0.08 });
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: Buffer.from(source.split(',')[1], 'base64') });
  await finished(page, 6);
  expect(await asked(page, 'read')).toHaveLength(1);
  expect(await asked(page, 'match')).toHaveLength(3);
  expect(await pairs(page)).toHaveLength(9);
});

test('it stops and goes on', async ({ page }) => {
  test.setTimeout(120000);
  await page.addInitScript(() => { if (!sessionStorage.getItem('reads')) sessionStorage.setItem('reads', '2'); });
  await start(page, SIX);
  await expect.poll(async () => (await asked(page, 'read')).length).toBe(3);
  const before = (await asked(page, 'read')).slice(0, 2).map(({ picture }) => picture);
  const panel = await openJobs(page);
  await expect(panel.getByRole('status')).toContainText('2/6');
  await panel.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('reads', '99'));
  await page.reload();
  await expect((await openJobs(page)).getByRole('status')).toContainText('2/6');
  expect(await page.evaluate(() => window.asked)).toEqual([]);
  await section(page).getByRole('button', { name: 'Resume', exact: true }).click();
  await finished(page, 6);
  const after = (await asked(page, 'read')).map(({ picture }) => picture);
  expect(after).toHaveLength(4);
  for (const picture of before) expect(after).not.toContain(picture);
  expect(await pairs(page)).toHaveLength(1);
});

test('the newest upload is first', async ({ page }) => {
  await start(page, [{ seed: 1, uploadDate: 2 }, { seed: 2, uploadDate: 3 }, { seed: 3, uploadDate: 1 }]);
  await finished(page, 3);
  const pictures = new Map((await stored(page)).map(({ id, thumbnailUrl }) => [thumbnailUrl, id]));
  expect((await asked(page, 'read')).map(({ picture }) => pictures.get(picture))).toEqual(['p1', 'p0', 'p2']);
  expect((await asked(page, 'nearest')).map(({ id }) => id)).toEqual(['p1', 'p0', 'p2']);
});

test('a turned photo is checked again', async ({ page }) => {
  test.setTimeout(120000);
  await start(page, SIX);
  await finished(page, 6);
  const before = await stored(page);
  await page.evaluate(() => { window.asked = []; });
  await page.getByRole('img', { name: 'Photo p5', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Photo Details', exact: true });
  await editor.getByRole('group', { name: 'Rotate', exact: true }).getByRole('button', { name: '90° right', exact: true }).click();
  await expect.poll(async () => (await stored(page)).find(({ id }) => id === 'p5').originalRevision).not.toBe(before.find(({ id }) => id === 'p5').originalRevision);
  await finished(page, 6);
  expect(await asked(page, 'read')).toHaveLength(1);
  expect((await asked(page, 'nearest')).map(({ id }) => id)).toEqual(['p5']);
  const after = await stored(page), turned = after.find(({ id }) => id === 'p5');
  expect(turned.duplicateCheck.originalRevision).toBe(turned.originalRevision);
  expect(turned.duplicateCheck.matches).toMatchObject([{ photoId: 'p0', frame: { turns: expect.any(Number) } }]);
  expect(after.find(({ id }) => id === 'p0').duplicateCheck).toEqual(before.find(({ id }) => id === 'p0').duplicateCheck);
  expect(await pairs(page)).toHaveLength(1);
});

test('a picture that cannot be read does not hold up the others', async ({ page }) => {
  await start(page, [{ seed: 1 }, { seed: 2 }]);
  await finished(page, 2);
  await page.evaluate(async () => {
    const { BrowserPhotoStorage } = await import('/services/browserPhotoStorage.ts'), storage = new BrowserPhotoStorage();
    const [photo] = await storage.loadPhotos();
    const broken = 'data:image/png;base64,AAAA';
    await storage.savePhoto({ ...photo, id: 'broken', uploadDate: 9, originalUrl: broken, thumbnailUrl: broken, thumbnailSource: 'original', duplicateCheck: undefined });
    await storage.savePhoto({ ...photo, id: 'later', uploadDate: 8, duplicateCheck: undefined });
  });
  await page.reload();
  await finished(page, 3);
  const panel = await openJobs(page);
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('status')).toContainText('3/4');
  await page.evaluate(() => { window.asked = []; });
  await panel.getByRole('button', { name: 'Retry failed photos', exact: true }).click();
  await expect.poll(async () => (await asked(page, 'read')).length).toBe(1);
});

test('a black band in a JPEG marks a new photo, not one from before', async ({ page }) => {
  test.setTimeout(60000);
  const band = { band: '#000', type: 'image/jpeg' };
  await start(page, [
    { id: 'new', seed: 1, uploadDate: CHECKED_FROM + DAY, ...band }, { id: 'before', seed: 2, uploadDate: CHECKED_FROM - DAY, ...band },
    { id: 'switched-off', seed: 3, uploadDate: CHECKED_FROM + DAY, needsRescan: false, ...band }, { id: 'white', seed: 4, uploadDate: CHECKED_FROM + DAY, ...band, band: '#fff' },
    { id: 'whole', seed: 5, uploadDate: CHECKED_FROM + DAY, type: 'image/jpeg' },
  ]);
  await finished(page, 5);
  const marks = Object.fromEntries((await stored(page)).map(({ id, needsRescan }) => [id, needsRescan]));
  expect(marks).toEqual({ new: true, before: undefined, 'switched-off': false, white: undefined, whole: undefined });
  await expect(page.locator('[data-photo="new"]').getByText('Needs rescanning')).toHaveCount(1); // shown without a reload
  expect(await asked(page, 'read')).toHaveLength(5); // saving the mark does not start the check anew
});

test('the Jobs window shows the check', async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => sessionStorage.setItem('reads', '2'));
  await start(page, SIX);
  const panel = await openJobs(page);
  await expect(panel.getByRole('status')).toContainText(/2\s*\/\s*6/);
  await expect(panel.getByRole('progressbar')).toHaveAttribute('value', '2');
  await panel.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('Paused');
  await panel.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' }); });
  await page.reload();
  await page.locator('header').getByRole('button', { name: 'Úlohy', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Duplikáty', exact: true }).getByRole('button', { name: 'Pozastaviť', exact: true })).toBeVisible();
});

test('the check waits until the other jobs are done', async ({ page }) => {
  await page.addInitScript(() => {
    // Answers for the scene model, one photo each time the test says so.
    const CountedWorker = window.Worker;
    window.scenes = [];
    window.Worker = class extends CountedWorker {
      constructor(url, options) { super(url, options); this.scene = String(url).includes('sceneEmbedding.worker'); }
      postMessage(message, ...rest) {
        if (!this.scene) return super.postMessage(message, ...rest);
        window.scenes.push(() => this.onmessage({ data: { type: 'result', descriptor: { embedding: Array(1024).fill(0.1), gray: Array(256).fill(0), mean: 1, deviation: 1, saturation: 0, aspect: 1 } } }));
      }
    };
  });
  await start(page, [{ seed: 1 }, { seed: 2 }]);
  await finished(page, 2);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    for (const photo of await storageService.loadPhotos()) await storageService.saveDuplicateCheck(photo, null);
    localStorage.setItem('ancestry-lens-similarity-paused', 'false');
  });
  await page.reload();
  for (const count of [1, 2]) {
    await expect.poll(() => page.evaluate(() => window.scenes.length)).toBe(count);
    expect(await page.evaluate(() => window.asked)).toEqual([]);
    if (count === 1) await expect((await openJobs(page)).getByRole('status')).toContainText('0/2');
    await page.evaluate(count => window.scenes[count - 1](), count);
  }
  await finished(page, 2);
  expect(await asked(page, 'read')).toHaveLength(2);
});

test('what was found belongs to one original', async ({ page }) => {
  await start(page, [{ seed: 1 }]);
  await finished(page, 1);
  const other = await paint(page, { seed: 2 });
  const result = await page.evaluate(async other => {
    const { storageService } = await import('/services/storageService.ts');
    localStorage.setItem('ancestry-lens-duplicates-paused', 'true');
    const [before] = await storageService.loadPhotos();
    const edited = await storageService.savePhoto({ ...before, description: 'Edited', duplicateCheck: undefined }, before);
    const replaced = await storageService.addScan(storageService.archiveKey(), edited, { dataUrl: other, fileName: 'other.png' }, null);
    const late = await storageService.saveDuplicateCheck(edited, before.duplicateCheck).then(() => 'saved', () => 'refused');
    const foreign = await storageService.saveDuplicateCheck(replaced, before.duplicateCheck).then(() => 'saved', () => 'refused');
    return { edited: edited.duplicateCheck?.copy, before: before.duplicateCheck.copy, replaced: replaced.duplicateCheck, late, foreign };
  }, other);
  expect(result.edited).toEqual(result.before);
  expect(result).toMatchObject({ late: 'refused', foreign: 'refused' });
  expect(result.replaced).toBeUndefined();
});

for (const folder of [false, true]) test(`a copy alone does not replace what was compared already: ${folder ? 'folder' : 'browser'}`, async ({ page }) => {
  await page.goto('/');
  const { url } = await paintPhoto(page);
  await savePainted(page, ['a', 'b'].map((id, index) => ({ id, fileName: `${id}.png`, originalUrl: url, uploadDate: index + 1 })), { a: { b: 0.9 } }, 'en', folder);
  const { saved, kept, renewed } = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const read = async () => (await storageService.loadPhotos()).find(({ id }) => id === 'a');
    const photo = await read(), { matches, ...check } = photo.duplicateCheck;
    const saved = await storageService.saveDuplicateCheck(photo, check), kept = (await read()).duplicateCheck;
    await storageService.saveDuplicateCheck(await read(), { ...check, version: check.version + 1 });
    return { saved, kept, renewed: (await read()).duplicateCheck };
  });
  expect(kept.matches).toMatchObject([{ photoId: 'b', similarity: 0.9 }]);
  expect(saved).toEqual({ duplicateCheck: kept }); // for the page
  expect(renewed.matches).toBeUndefined();
});

for (const folder of [false, true]) test(`a finished comparison adds to what another page found: ${folder ? 'folder' : 'browser'}`, async ({ page }) => {
  await page.goto('/');
  const { url } = await paintPhoto(page);
  await savePainted(page, ['a', 'b', 'c'].map((id, index) => ({ id, fileName: `${id}.png`, originalUrl: url, uploadDate: index + 1 })), { a: { b: 0.9 } }, 'en', folder);
  const { saved, added, dropped, late } = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const read = async () => (await storageService.loadPhotos()).find(({ id }) => id === 'a');
    const photo = await read(), check = photo.duplicateCheck, [match] = check.matches;
    const saved = await storageService.saveDuplicateCheck(photo, { ...check, matches: [] });
    await storageService.saveDuplicateCheck(await read(), { ...check, matches: [{ ...match, photoId: 'c', similarity: 0.8 }, { ...match, similarity: 0.7 }] });
    const added = (await read()).duplicateCheck.matches;
    await storageService.saveDuplicateCheck(await read(), { ...check, matches: [] }, ['b']); // b was joined into another photo
    const dropped = (await read()).duplicateCheck.matches;
    await storageService.saveDuplicateCheck(await read(), { ...check, matches: [{ ...match, photoId: 'c', originalRevision: 'older' }] });
    return { saved, added, dropped, late: (await read()).duplicateCheck.matches };
  });
  expect(saved.duplicateCheck.matches).toMatchObject([{ photoId: 'b', similarity: 0.9 }]);
  expect(added.map(({ photoId, similarity }) => [photoId, similarity])).toEqual([['c', 0.8], ['b', 0.7]]);
  expect(dropped.map(({ photoId }) => photoId)).toEqual(['c']);
  expect(late.map(({ originalRevision }) => originalRevision)).toEqual(['older', dropped[0].originalRevision]); // compared with an older scan of c
});

test('a picture that is no download is not kept by the worker', async ({ page }) => {
  await watch(page);
  await page.goto('/');
  const originalUrl = await paint(page, { seed: 1 });
  await page.evaluate(async originalUrl => {
    const { createDuplicateChecker } = await import('/services/duplicateCheck.ts');
    const checker = createDuplicateChecker(), photo = { id: 'a', originalUrl };
    await checker.read(photo);
    await checker.matchPhotos(photo, { ...photo, id: 'b' });
    checker.dispose();
  }, originalUrl);
  const [read, match] = await page.evaluate(() => window.asked);
  expect(read.original).toBeUndefined();
  expect(match.originals.filter(Boolean)).toEqual([]);
});

test.describe('in the cloud', () => {
  const cloud = async page => {
    await watch(page);
    await enable(page);
    await page.goto('/');
    const scans = [await paint(page, { seed: 1 }), await paint(page, { seed: 1, cut: 0.12 }), await paint(page, { seed: 2, band: '#000' })];
    const uploadDate = CHECKED_FROM + DAY, of = originalUrl => ({ originalUrl, thumbnailUrl: originalUrl, dateOfPhoto: '1950', changedBy: 'someone', changedVia: 'app', uploadDate });
    return archive({ photos: { one: photo('one', of(scans[0])), two: photo('two', of(scans[1])), broken: photo('broken', of(scans[2])) } });
  };

  /** The archive is open and its search data was read: the other job, which is paused, no longer waits for it. */
  const searchDataSettled = async page => {
    await openJobs(page);
    await expect(jobs(page).getByRole('region', { name: 'Photo similarity', exact: true }).getByRole('status').first()).toContainText('Similarity scan paused');
  };
  /** The check starts 50 ms after it is allowed to. On a slow computer this timer of the same page is late as well, but never earlier. */
  const nothingAsked = async page => {
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
    expect(await page.evaluate(() => window.asked)).toEqual([]);
  };

  test('relatives run no check', async ({ page }) => {
    const { server } = await openCloudApp(page, { role: 'relative', data: await cloud(page) });
    await expect(page.locator('main .rk-tile:visible')).toHaveCount(3); // all a relative ever loads: no search data
    await nothingAsked(page);
    expect(server.written.filter(({ path }) => !path.startsWith('members/'))).toEqual([]);
  });

  test('no family details change, and a mark is signed', async ({ page }) => {
    test.setTimeout(60000);
    const data = await cloud(page), before = structuredClone(Object.values(data)[0].photos);
    const { server, records } = await openCloudApp(page, { role: 'editor', data });
    await expect.poll(() => Object.values(records.photoIndexes || {}).filter(({ duplicateCheck }) => duplicateCheck?.matches).length, { timeout: 30000 }).toBe(3);
    const { broken, ...others } = records.photos;
    expect(others).toEqual({ one: before.one, two: before.two });
    expect(broken).toEqual({ ...before.broken, needsRescan: true, changedBy: 'anna@example.invalid', changedVia: 'app' });
    expect(server.written.filter(({ path }) => path.startsWith('photos/'))).toHaveLength(1);
    expect(await pairs(page)).toEqual([]); // the records come without the search data
    expect(records.photoIndexes.one.duplicateCheck.matches.length + records.photoIndexes.two.duplicateCheck.matches.length).toBe(2);

    // The search data comes later than the photos. The check waits for it, and has nothing to do then.
    await page.reload();
    await searchDataSettled(page);
    await expect(section(page).getByRole('status')).toContainText('3/3');
    await nothingAsked(page);

    // When it cannot be read, everything would look unchecked.
    server.deniedLists.push('photoIndexes');
    await page.reload();
    await openJobs(page);
    await expect(jobs(page).getByRole('alert')).toContainText('could not be loaded');
    await expect(section(page).getByRole('status')).toContainText('Waiting for archive');
    await nothingAsked(page);
  });

  test('a page that was opened earlier keeps what another device compared meanwhile', async ({ page }) => {
    const data = await cloud(page), records = Object.values(data)[0];
    await page.addInitScript(name => localStorage.setItem(name, 'true'), PAUSED);
    await openCloudApp(page, { role: 'editor', data });
    await searchDataSettled(page);
    const theirs = matches => ({ duplicateCheck: { version: 1, originalRevision: 'legacy-v1', copy: { width: 1, height: 1, data: 'AA==' }, matches } });
    const match = { photoId: 'two', similarity: 0.9, originalRevision: 'legacy-v1', outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } };
    records.photoIndexes = { one: theirs([match]), two: theirs([]), broken: theirs([]) };
    await section(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(section(page).getByRole('status')).toContainText('3/3');
    await expect.poll(async () => (await asked(page, 'read')).length).toBe(3);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500))); // the next step would have started
    expect(await asked(page, 'match')).toEqual([]);
    expect(records.photoIndexes.one.duplicateCheck.matches).toEqual([match]);
  });

  test('a page that finds nothing keeps the pair another device found meanwhile', async ({ page }) => {
    const data = await cloud(page), records = Object.values(data)[0];
    const copyOnly = { version: 1, originalRevision: 'legacy-v1', copy: { width: 1, height: 1, data: 'AAA=' } };
    records.photoIndexes = { one: { duplicateCheck: copyOnly } };
    await page.addInitScript(name => localStorage.setItem(name, 'true'), PAUSED);
    await openCloudApp(page, { role: 'editor', data });
    await searchDataSettled(page);
    const match = { photoId: 'later', similarity: 0.9, originalRevision: 'legacy-v1', outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } };
    records.photoIndexes.one = { duplicateCheck: { ...copyOnly, matches: [match] } };
    const kept = await page.evaluate(async check => {
      const { storageService } = await import('/services/storageService.ts');
      const one = (await storageService.loadPhotos()).find(({ id }) => id === 'one');
      return storageService.saveDuplicateCheck(one, { ...check, matches: [] });
    }, copyOnly);
    expect(kept.duplicateCheck.matches).toEqual([match]);
    expect(records.photoIndexes.one.duplicateCheck.matches).toEqual([match]);
  });

  test('the original of an enhanced photo is loaded once in a run', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    await watch(page);
    await enable(page);
    await page.goto('/');
    const loads = {}, photos = {};
    for (const [index, picture] of [{ seed: 1 }, { seed: 1, cut: 0.05 }, { seed: 1, cut: 0.1 }, { seed: 1, cut: 0.15 }, { seed: 2 }, { seed: 3 }].entries()) {
      const id = `p${index}`, body = Buffer.from((await paint(page, picture)).split(',')[1], 'base64');
      await page.route(`**/painted/${id}.png`, route => { loads[id] = (loads[id] ?? 0) + 1; return route.fulfill({ contentType: 'image/png', headers: { 'cache-control': 'no-store' }, body }); });
      photos[id] = photo(id, { originalUrl: `${baseURL}/painted/${id}.png`, restoredUrl: photo('x').originalUrl, thumbnailSource: 'restored', uploadDate: index + 1 });
    }
    const data = archive({ photos }), records = Object.values(data)[0];
    await openCloudApp(page, { role: 'editor', data });
    await expect.poll(() => Object.values(records.photoIndexes ?? {}).filter(({ duplicateCheck }) => duplicateCheck?.matches).length, { timeout: 60000 }).toBe(6);
    expect(loads).toEqual(Object.fromEntries(Object.keys(photos).map(id => [id, 1])));
  });

  test('a new copy takes the place of all that was found before, and leaves the other search data alone', async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem('reads', '1')); // stops while the copies are made
    const data = await cloud(page), records = Object.values(data)[0];
    const other = { similarityIndex: { modelId: 'model', preprocessingVersion: 1, originalRevision: 'legacy-v1' }, faceRecognition: { modelId: 'faces', faces: [] } };
    const old = { version: 0, originalRevision: 'legacy-v1', copy: { width: 1, height: 1, data: 'AA==' }, matches: [] };
    records.photoIndexes = Object.fromEntries(['one', 'two', 'broken'].map(id => [id, { ...structuredClone(other), duplicateCheck: structuredClone(old) }]));
    await openCloudApp(page, { role: 'editor', data });
    const renewed = () => Object.keys(records.photoIndexes).filter(id => records.photoIndexes[id].duplicateCheck?.version !== 0);
    await expect.poll(async () => [renewed().length, (await asked(page, 'read')).length]).toEqual([1, 2]);
    const [id] = renewed(), { updatedAt, ...record } = records.photoIndexes[id];
    expect(record).toEqual({ ...other, duplicateCheck: { version: 1, originalRevision: 'legacy-v1', copy: { width: 64, height: expect.any(Number), data: expect.any(String) } } });
    expect(updatedAt).toBeTruthy();

    await page.evaluate(async id => {
      const { storageService } = await import('/services/storageService.ts');
      await storageService.saveDuplicateCheck((await storageService.loadPhotos()).find(photo => photo.id === id), null);
    }, id);
    const { updatedAt: later, ...left } = records.photoIndexes[id];
    expect(left).toEqual(other);
  });
});
