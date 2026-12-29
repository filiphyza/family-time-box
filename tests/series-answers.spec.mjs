import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo as cloudPhoto } from './cloud-app.mjs';

// What becomes of the family's answers about series: undo, two devices, joined photos, history, other archives and roles.
const photo = (id, more = {}) => ({ id, originalUrl: `blob:${id}`, fileName: `${id}.jpg`, description: id, dateOfPhoto: '', people: [], tags: [], faceTags: [], uploadDate: 1, isRestoring: false, ...more });

test('undo takes back only what the answer added', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async photo => {
    const { photoDetails, undoBulkEdit } = await import('/utils/photoDetails.ts');
    const undo = (before, after, now) => { const { notInSeries, notWith, notFromSeries, series } = undoBulkEdit({ ...photo, ...now }, photoDetails({ ...photo, ...before }), photoDetails({ ...photo, ...after })); return JSON.parse(JSON.stringify({ notInSeries, notWith, notFromSeries, series })); };
    return [
      undo({}, { notInSeries: ['a'] }, { notInSeries: ['a'] }),
      undo({ notInSeries: ['z'] }, { notInSeries: ['z', 'a'] }, { notInSeries: ['z', 'a', 'b'] }), // b was declined meanwhile
      undo({ notInSeries: ['a'] }, { notInSeries: [], series: { id: 'a', name: 'A' } }, { series: { id: 'a', name: 'A' } }), // added to a series declined before
      undo({}, { notWith: ['x', 'y'] }, { notWith: ['x', 'y', 'q'] }),
      undo({ notFromSeries: { date: '1980' } }, { notFromSeries: { date: '1980', location: 'Senica' } }, { notFromSeries: { date: '1980', location: 'Senica' } }),
      undo({}, { notFromSeries: { location: 'Senica' } }, { notFromSeries: { location: 'Myjava' } }), // somebody declined another place since
    ];
  }, photo('p'))).toEqual([{}, { notInSeries: ['z', 'b'] }, { notInSeries: ['a'] }, { notWith: ['q'] }, { notFromSeries: { date: '1980' } }, { notFromSeries: { location: 'Myjava' } }]);
});

test('undoing a step about a series leaves a date that was confirmed since', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async photo => {
    const { photoDetails, undoBulkEdit } = await import('/utils/photoDetails.ts');
    const ai = { ...photo, dateOfPhoto: '1980', aiMetadata: { dateOfPhoto: { value: '1980', sourcePhotoIds: [] } }, autoSuggestions: { metadata: true } }, joined = { ...ai, series: { id: 's', name: 'S' } };
    const { aiMetadata, autoSuggestions, series, dateOfPhoto } = undoBulkEdit({ ...joined, aiMetadata: {}, autoSuggestions: undefined }, photoDetails(ai), photoDetails(joined));
    return [aiMetadata, autoSuggestions ?? null, series ?? null, dateOfPhoto];
  }, photo('p'))).toEqual([{}, null, null, '1980']);
});

test('two devices declining different things keep both', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async photo => {
    const { photoChanges, applyPhotoChanges } = await import('/utils/photoChanges.ts');
    const base = { ...photo, notInSeries: ['z'] }, mine = { ...base, notInSeries: ['z', 'a'], notWith: ['x'], notFromSeries: { date: '1980' } }, theirs = { ...base, notInSeries: ['z', 'b'], notWith: ['y'], notFromSeries: { location: 'Senica' } };
    const { notInSeries, notWith, notFromSeries } = applyPhotoChanges(theirs, photoChanges(base, mine));
    return { notInSeries: notInSeries.sort(), notWith: notWith.sort(), notFromSeries };
  }, photo('p'))).toEqual({ notInSeries: ['a', 'b', 'z'], notWith: ['x', 'y'], notFromSeries: { date: '1980', location: 'Senica' } });
});

test('joining two photos keeps what was declined, except what the kept photo contradicts', async ({ page }) => {
  await page.goto('/');
  const join = (kept, removed) => page.evaluate(async ({ kept, removed }) => {
    const { joinPhotos } = await import('/utils/joinPhotos.ts');
    const { notInSeries, notWith, notFromSeries } = joinPhotos(kept, removed, null, { fields: {}, faces: {} }, []);
    return JSON.parse(JSON.stringify({ notInSeries, notWith, notFromSeries }));
  }, { kept, removed });
  expect(await join(photo('a', { notInSeries: ['s'], notWith: ['b', 'x'], notFromSeries: { date: '1980' } }), photo('b', { notInSeries: ['s', 't'], notWith: ['a', 'y'], notFromSeries: { date: '1981', location: 'Senica' } })))
    .toEqual({ notInSeries: ['s', 't'], notWith: ['x', 'y'], notFromSeries: { date: '1980', location: 'Senica' } });
  expect(await join(photo('a', { series: { id: 't', name: 'T' }, location: 'Senica', dateOfPhoto: '1980' }), photo('b', { notInSeries: ['t'], notFromSeries: { date: '1980', location: 'Senica' } }))).toEqual({});
});

const TRIP = { series: { id: 'trip', name: 'Trip' } };
const data = (extra = {}) => archive({ photos: { a: cloudPhoto('a', { description: 'Garden', location: 'Senica', ...TRIP }), b: cloudPhoto('b', { description: 'Orchard', location: 'Senica', ...TRIP }), c: cloudPhoto('c', { description: 'Gate', ...TRIP }), ...extra } });
const start = page => page.getByRole('button', { name: /^Review/ });
const panel = page => page.getByRole('region', { name: 'Review', exact: true });

test('in the shared archive an answer counts for every editor, and undo takes it back', async ({ page }) => {
  const shared = data(), { records } = await openCloudApp(page, { data: shared, role: 'editor' });
  await expect(start(page)).toHaveText('Review(1)');
  await start(page).click();
  await panel(page).getByRole('button', { name: 'Use for 1 photo', exact: true }).click();
  await expect.poll(() => records.photos.c.location).toBe('Senica');
  await panel(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => records.photos.c.location || '').toBe('');
  await panel(page).getByRole('button', { name: 'Not for these', exact: true }).click();
  await expect.poll(() => records.photos.c.notFromSeries).toEqual({ location: 'Senica' });
  await openCloudApp(page, { user: 'jan', data: shared, role: 'editor' });
  await page.waitForTimeout(1000); // the suggestions are worked out
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
});

test('relatives get no suggestions about series', async ({ page }) => {
  await openCloudApp(page, { data: data(), role: 'relative' });
  await page.waitForTimeout(800);
  await expect(start(page)).toHaveCount(0);
  await expect(page.getByText('Place from the series')).toHaveCount(0);
});

test('the history names the series and photos, not their ids', async ({ page }) => {
  const at = Date.UTC(2026, 11, 30, 10), entry = (number, changes) => ({ kind: 'photo', targetId: 'c', targets: ['photo:c'], record: {}, label: 'Gate', action: 'changed', by: 'jan@example.invalid', via: 'app', at: at + number * 1000, changes });
  const history = { h1: entry(1, [{ field: 'notInSeries', after: ['trip'] }, { field: 'notWith', after: ['b'] }]), h2: entry(2, [{ field: 'notFromSeries.location', after: 'Senica' }]) };
  const all = data(); Object.values(all)[0].history = history;
  await openCloudApp(page, { data: all, role: 'editor' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Configuration', exact: true }).getByRole('button', { name: 'Change history', exact: true }).click();
  const list = page.getByRole('list', { name: 'Changes', exact: true });
  await expect(list).toContainText('Not in this series: nothing → Trip');
  await expect(list).toContainText('Not a series with: nothing → Orchard');
  await expect(list).toContainText('Not taken from the series: Place: nothing → Senica');
});

test('an archive in a folder keeps the answers', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async photos => {
    const root = await navigator.storage.getDirectory(), handle = await root.getDirectoryHandle('series-archive', { create: true });
    window.showDirectoryPicker = async () => handle;
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    if (!await storageService.connectFileSystem()) throw new Error('Could not select test archive');
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    for (const item of photos) await storageService.savePhoto({ ...item, originalUrl: canvas.toDataURL() });
  }, [photo('a', { ...TRIP, location: 'Senica' }), photo('b', { ...TRIP, location: 'Senica' }), photo('c', TRIP)]);
  await page.reload();
  await expect(start(page)).toHaveText('Review(1)');
  await start(page).click();
  await panel(page).getByRole('button', { name: 'Not for these', exact: true }).click();
  await expect(panel(page)).toContainText('Senica: not used.');
  await page.reload();
  await page.waitForTimeout(1000);
  await expect(start(page)).toHaveAttribute('aria-disabled', 'true');
});
