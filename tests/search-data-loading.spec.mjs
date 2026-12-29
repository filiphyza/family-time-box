import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo } from './cloud-app.mjs';

// The jobs save what they find apart from the photos. A page that could not read it must not do all of it again.
const jobs = page => page.getByRole('dialog', { name: 'Jobs', exact: true });
const openJobs = page => page.locator('header').getByRole('button', { name: 'Jobs', exact: true }).click();
const missing = page => jobs(page).getByRole('alert').filter({ hasText: 'could not be loaded' });
const NAMES = ['Background face recognition', 'Photo similarity', 'Duplicate photos'];
const PAUSES = ['ancestry-lens-recognition-paused', 'ancestry-lens-similarity-paused', 'ancestry-lens-duplicates-paused'];
const at = second => new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString();
const FACES = { modelId: 'sface', faces: [] };

/** Photos and what was saved for them, the first one longest ago. */
const many = count => {
  const ids = Array.from({ length: count }, (_, index) => `p${String(index).padStart(3, '0')}`);
  return archive({ photos: Object.fromEntries(ids.map((id, index) => [id, photo(id, { uploadDate: index + 1 })])),
    photoIndexes: Object.fromEntries(ids.map((id, index) => [id, { faceRecognition: FACES, updatedAt: at(index * 60) }])) });
};
const load = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return storageService.loadPhotoIndexes().then(found => found.size, error => String(error.code));
});

test('no job starts when the saved results cannot be read, and all go on once they can', async ({ page }) => {
  await page.addInitScript(names => {
    for (const name of names) localStorage.setItem(name, 'false');
    window.workers = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker { constructor(url, options) { super(url, options); window.workers.push(String(url)); } };
  }, PAUSES);
  const data = archive();
  const { server, records } = await openCloudApp(page, { role: 'editor', data, waitFor: false });
  server.deniedLists.push('photoIndexes');
  await page.reload();
  await page.locator('.rk-gallery img').first().waitFor();
  records.photoIndexes = {};
  server.written.length = 0;
  await openJobs(page);
  await expect(missing(page)).toBeVisible();
  for (const name of NAMES) await expect(jobs(page).getByRole('region', { name, exact: true }).getByRole('status').first()).toContainText('Waiting for archive');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 800)));
  expect(await page.evaluate(() => window.workers)).toEqual([]);
  expect(server.written.filter(({ path }) => path.startsWith('photoIndexes/'))).toEqual([]);

  server.deniedLists.length = 0;
  await missing(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(missing(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.workers.length)).toBeGreaterThan(0);
});

test('a page tries again by itself after the connection was cut', async ({ page }) => {
  const { server } = await openCloudApp(page, { role: 'editor', data: many(3), waitFor: false });
  let cut = true;
  server.listed = collection => collection === 'photoIndexes' && cut;
  await page.reload();
  await openJobs(page);
  await expect(missing(page)).toBeVisible({ timeout: 20000 });
  cut = false;
  await expect(missing(page)).toHaveCount(0, { timeout: 25000 });
});

test('results come in parts, and what has arrived is not asked for again, also after a reload', async ({ page }) => {
  test.setTimeout(90000);
  const { server } = await openCloudApp(page, { role: 'relative', data: many(230), waitFor: false }); // a relative's page asks for none by itself
  await page.locator('.rk-gallery img').first().waitFor();
  const asked = [];
  let cutAt = 2;
  server.listed = (collection, ids) => { if (collection !== 'photoIndexes') return false; asked.push(ids); return asked.length >= cutAt; };
  expect(await load(page)).toBe('unavailable');
  expect(asked[0]).toHaveLength(100);
  await page.reload();
  await page.locator('.rk-gallery img').first().waitFor();
  asked.length = 0; cutAt = Infinity;
  expect(await load(page)).toBe(230);
  // The ten minutes before the newest one are read again.
  expect(asked.flat().length).toBeLessThan(150);
  expect(asked.flat()).not.toContain('p050');
  asked.length = 0;
  expect(await load(page)).toBe(230);
  expect(asked.flat().length).toBeLessThan(15);
});

test('results without a time are found as well, also in parts', async ({ page }) => {
  test.setTimeout(60000);
  const data = many(130);
  for (const record of Object.values(Object.values(data)[0].photoIndexes)) delete record.updatedAt;
  const { server } = await openCloudApp(page, { role: 'relative', data });
  const asked = [];
  let cut = true;
  server.listed = (collection, ids) => { if (collection !== 'photoIndexes' || !ids.length) return false; asked.push(ids.length); return cut && asked.length >= 2; };
  expect(await load(page)).toBe('unavailable');
  cut = false; asked.length = 0;
  expect(await load(page)).toBe(130);
  expect(asked).toEqual([30]);
});

test('a new record on a device that has only a part of the changes does not hide the others', async ({ page }) => {
  test.setTimeout(90000);
  const data = many(230);
  const { server, records } = await openCloudApp(page, { role: 'relative', data });
  expect(await load(page)).toBe(230);
  // Another device goes through all photos again, and this one gets the first hundred, and then the last one by itself.
  Object.values(records.photoIndexes).forEach((record, index) => { record.faceRecognition = { modelId: 'later', faces: [] }; record.updatedAt = at(1e6 + index * 60); });
  let asked = 0;
  server.listed = collection => collection === 'photoIndexes' && ++asked >= 2;
  expect(await load(page)).toBe('unavailable');
  server.listed = null;
  const later = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    await fs.getDocFromServer(fs.doc(storageService.adapter.db, 'photoIndexes', 'p229'));
    const found = [...(await storageService.loadPhotoIndexes()).values()];
    return found.filter(({ indexes }) => indexes.faceRecognition.modelId === 'later').length;
  });
  expect(later).toBe(230);
});
