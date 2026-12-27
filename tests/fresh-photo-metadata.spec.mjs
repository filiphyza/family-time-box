import { test, expect } from '@playwright/test';

const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const caption = page => editor(page).getByPlaceholder("Grandma's 60th birthday at the lake house...");
const place = page => editor(page).locator('input[list]').first();

async function seed(page) {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 40;
    for (const index of [1, 2]) await storageService.savePhoto({
      id: `fresh-${index}`, fileName: `${index}.png`, originalUrl: canvas.toDataURL(), uploadDate: index,
      description: `Memory ${index}`, location: '', people: ['Anna'], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false,
    });
  });
  await page.reload();
  await expect(page.getByRole('img', { name: 'Memory 1', exact: true })).toBeVisible();
}
const open = (page, index) => page.getByRole('img', { name: `Memory ${index}`, exact: true }).click();
// Another tab has its own storage service, like another device.
const saveElsewhere = (page, id, changes) => page.evaluate(async ({ id, changes }) => {
  const { storageService } = await import('/services/storageService.ts');
  const photo = (await storageService.loadPhotos()).find(item => item.id === id);
  await storageService.savePhoto({ ...photo, ...changes }, photo);
}, { id, changes });
const stored = (page, id) => page.evaluate(async id => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).find(photo => photo.id === id);
}, id);

test('opening a photo and moving to the next one show what another tab saved', async ({ page, context }) => {
  await seed(page);
  const other = await context.newPage(); await other.goto('/');
  await saveElsewhere(other, 'fresh-2', { description: 'Written elsewhere', location: 'Trnava' });
  await saveElsewhere(other, 'fresh-1', { description: 'Also elsewhere' });
  await open(page, 2);
  await expect(caption(page)).toHaveValue('Written elsewhere');
  await expect(place(page)).toHaveValue('Trnava');
  // The arrows show while the pointer is near the edge of the window.
  const previous = page.getByRole('button', { name: 'Previous photo', exact: true });
  const isLast = await previous.isEnabled();
  const { width, height } = page.viewportSize();
  await page.mouse.move(isLast ? 5 : width - 5, height / 2);
  await (isLast ? previous : page.getByRole('button', { name: 'Next photo', exact: true })).click();
  await expect(caption(page)).toHaveValue('Also elsewhere');
});

test('editing an outdated photo keeps the fields and people saved elsewhere', async ({ page, context }) => {
  await seed(page);
  await open(page, 1);
  await expect(caption(page)).toHaveValue('Memory 1');
  const other = await context.newPage(); await other.goto('/');
  // The photo is already open, so this tab does not know about these.
  await saveElsewhere(other, 'fresh-1', { location: 'Trnava', people: ['Anna', 'Peter'] });
  await caption(page).fill('Typed here'); await caption(page).blur();
  await expect.poll(async () => (await stored(other, 'fresh-1')).description).toBe('Typed here');
  expect(await stored(other, 'fresh-1')).toMatchObject({ location: 'Trnava', people: ['Anna', 'Peter'] });
});

test('typing during the refresh is kept, and the rest is updated', async ({ page, context }) => {
  await seed(page);
  const other = await context.newPage(); await other.goto('/');
  await saveElsewhere(other, 'fresh-1', { description: 'Elsewhere', location: 'Trnava', people: ['Anna', 'Peter'] });
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const load = storageService.adapter.loadPhoto.bind(storageService.adapter);
    storageService.adapter.loadPhoto = async photo => {
      const latest = await load(photo);
      await new Promise(resolve => { window.finishRefresh = resolve; });
      return latest;
    };
  });
  await open(page, 1);
  await expect.poll(() => page.evaluate(() => Boolean(window.finishRefresh))).toBe(true);
  await caption(page).fill('Typed here'); await caption(page).blur();
  await expect.poll(async () => (await stored(other, 'fresh-1')).description).toBe('Typed here');
  await page.evaluate(() => window.finishRefresh());
  await expect(place(page)).toHaveValue('Trnava');
  await expect(caption(page)).toHaveValue('Typed here');
  expect(await stored(other, 'fresh-1')).toMatchObject({ description: 'Typed here', location: 'Trnava', people: ['Anna', 'Peter'] });
});

test('a photo deleted elsewhere is not brought back by an edit, and a failed refresh keeps it usable', async ({ page, context }) => {
  await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.adapter.loadPhoto = async () => { throw new Error('offline'); };
  });
  await open(page, 1);
  await caption(page).fill('Still editable'); await caption(page).blur();
  const other = await context.newPage(); await other.goto('/');
  await expect.poll(async () => (await stored(other, 'fresh-1')).description).toBe('Still editable');
  await other.evaluate(async () => (await import('/services/storageService.ts')).storageService.deletePhoto('fresh-1'));
  await caption(page).fill('Too late'); await caption(page).blur();
  await expect(editor(page).getByText(/Changes could not be saved/)).toBeVisible();
  expect(await stored(other, 'fresh-1')).toBeUndefined();
});

test('folder archives refresh metadata, keep image URLs and save only what changed', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('fresh-folder', { create: true });
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    window.showDirectoryPicker = async () => folder;
    await storageService.connectFileSystem();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
    await storageService.savePhoto({ id: 'f', fileName: 'f.png', originalUrl: canvas.toDataURL(), uploadDate: 1, description: 'Old',
      location: '', people: [], faceTags: [], tags: [], dateOfPhoto: '', isRestoring: false });
    const photo = (await storageService.loadPhotos())[0];
    const file = await folder.getFileHandle('ancestry_db.json');
    const read = async () => JSON.parse(await (await file.getFile()).text());
    const change = async values => { const all = await read(); Object.assign(all[0], values); const w = await file.createWritable(); await w.write(JSON.stringify(all)); await w.close(); };
    await change({ location: 'Trnava' });
    const refreshed = await storageService.refreshPhoto('f');
    const unchanged = await storageService.refreshPhoto('f') === refreshed;
    await change({ dateOfPhoto: '1970' });
    await storageService.savePhoto({ ...refreshed, description: 'New' }, refreshed);
    return { sameImage: refreshed.originalUrl === photo.originalUrl, location: refreshed.location, unchanged, record: (await read())[0] };
  });
  expect(result).toMatchObject({ sameImage: true, location: 'Trnava', unchanged: true, record: { description: 'New', location: 'Trnava', dateOfPhoto: '1970' } });
  expect(result.record.originalUrl).toMatch(/^images\//);
});

test('cloud saves send only the changed fields', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'cloud',
      firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId: 'demo-fresh', storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
    const adapter = storageService.adapter;
    // Firestore applies queued writes to its on-device copy, so no server is needed.
    const source = await (await fetch('/services/storageService.ts')).text();
    const fs = await import(source.match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    await fs.disableNetwork(adapter.db);
    const base = { id: 'c', fileName: 'c.png', originalUrl: 'https://example.invalid/c', uploadDate: 1, description: 'Old', location: 'Nitra', people: ['Anna', 'Eva'],
      faceTags: [], tags: [], dateOfPhoto: '', isRestoring: false, notes: 'gone soon', taggedAt: { 'name:j. k.': 1 }, aiMetadata: { description: { value: 'Old', sourcePhotoIds: [] } } };
    const reference = fs.doc(adapter.db, 'photos', 'c');
    // The server's record: like base, but edited on another device.
    void fs.setDoc(reference, { ...base, location: 'Trnava', people: ['Anna', 'Eva', 'Peter'], aiMetadata: { ...base.aiMetadata, dateOfPhoto: { value: '1970', sourcePhotoIds: [] } } });
    const { notes, ...next } = base;
    void adapter.savePhoto({ ...next, description: 'New', people: ['Anna', 'Jana'], taggedAt: { 'name:j. k.': 2 }, aiMetadata: {} }, false, false, base);
    await new Promise(resolve => setTimeout(resolve, 200));
    return (await fs.getDocFromCache(reference)).data();
  });
  expect(result).toMatchObject({ description: 'New', location: 'Trnava', people: ['Anna', 'Peter', 'Jana'], taggedAt: { 'name:j. k.': 2 },
    aiMetadata: { dateOfPhoto: { value: '1970', sourcePhotoIds: [] } } });
  expect(result).not.toHaveProperty('notes');
  expect(result.aiMetadata).not.toHaveProperty('description');
});
