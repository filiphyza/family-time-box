import { test, expect } from '@playwright/test';

const metadata = {
  id: 'enhanced-photo', fileName: 'family-scan.png', uploadDate: 123456,
  description: 'Family in the garden', location: 'Bratislava', dateOfPhoto: '1976-08',
  people: ['Anna', 'Peter'], tags: ['family', 'garden'],
  faceTags: [{ id: 'anna-face', name: 'Anna', x: 32, y: 45 }], isRestoring: false,
};

const details = ({ originalUrl, originalRevision, restoredUrl, thumbnailUrl, thumbnailSource, similarityIndex, ...fields }) => fields;

async function seed(page, { folder = false, enhanced = true, language = 'en' } = {}) {
  await page.addInitScript(() => localStorage.setItem('ancestry-lens-gemini-key', 'test-key'));
  await page.goto('/');
  const images = await page.evaluate(async ({ metadata, folder, enhanced, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    if (folder) {
      const root = await navigator.storage.getDirectory();
      const archive = await root.getDirectoryHandle('remove-enhanced-archive', { create: true });
      window.showDirectoryPicker = async () => archive;
      storageService.saveSettings({ language, storageType: 'filesystem' });
      if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
    } else storageService.saveSettings({ ...storageService.getSettings(), language });
    const canvas = document.createElement('canvas'); canvas.width = 80; canvas.height = 60;
    const context = canvas.getContext('2d');
    const image = color => { context.fillStyle = color; context.fillRect(0, 0, 80, 60); return canvas.toDataURL(); };
    const original = image('#a02020'), restored = image('#208020');
    await storageService.savePhoto({ ...metadata, originalUrl: original, ...(enhanced ? { restoredUrl: restored } : {}) });
    return { original, restored };
  }, { metadata, folder, enhanced, language });
  await page.reload();
  await page.getByRole('img', { name: metadata.description, exact: true }).click();
  return { editor: page.getByRole('dialog', { name: language === 'sk' ? 'Detaily fotky' : 'Photo Details', exact: true }), ...images };
}

async function stored(page) {
  return page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    if (storageService.getSettings().storageType === 'filesystem') await storageService.restoreFileSystem();
    const [photo] = await storageService.loadPhotos();
    const toDataUrl = async source => {
      if (!source?.startsWith('blob:')) return source;
      const blob = await (await fetch(source)).blob();
      return new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob);
      });
    };
    return { ...photo, originalUrl: await toDataUrl(photo.originalUrl), restoredUrl: await toDataUrl(photo.restoredUrl), thumbnailUrl: await toDataUrl(photo.thumbnailUrl) };
  });
}

/** Whether the picture is the red original rather than the green enhancement. */
const showsOriginal = image => image.evaluate(async element => {
  await element.decode();
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d'); context.drawImage(element, 0, 0, 1, 1);
  const [red, green] = context.getImageData(0, 0, 1, 1).data;
  return red > green;
});

const removeButton = editor => editor.getByRole('button', { name: 'Remove enhanced version', exact: true });

for (const folder of [false, true]) {
  test(`removing the enhanced version returns to the original and keeps all details (${folder ? 'folder' : 'browser'})`, async ({ page }, testInfo) => {
    const { editor, original } = await seed(page, { folder });
    const before = await stored(page);
    expect(await showsOriginal(editor.getByRole('img', { name: 'Main view' }))).toBe(false);
    // An edit that is still being saved must survive.
    const description = 'Latest description';
    await editor.getByRole('textbox', { name: 'Description', exact: true }).fill(description);
    await removeButton(editor).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('remove-enhanced.png') });
    page.once('dialog', dialog => dialog.accept());
    await removeButton(editor).click();
    await expect(editor.getByRole('status').filter({ hasText: 'Enhanced version removed' })).toBeVisible();
    await expect(removeButton(editor)).toHaveCount(0);
    await expect(editor.getByTitle('Toggle Original/Restored')).toHaveCount(0);
    await expect(editor.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
    expect(await showsOriginal(editor.getByRole('img', { name: 'Main view' }))).toBe(true);
    const saved = await stored(page);
    expect(details(saved)).toEqual({ ...metadata, description });
    expect(saved.originalUrl).toBe(original);
    expect(saved.originalRevision).toBe(before.originalRevision);
    expect(saved.restoredUrl).toBeUndefined();
    expect(saved.thumbnailSource).toBe('original');
    // The gallery shows the original too, and later edits do not bring the enhancement back.
    await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Edited afterwards'); await editor.getByRole('textbox', { name: 'Description', exact: true }).blur();
    await expect.poll(async () => (await stored(page)).description).toBe('Edited afterwards');
    await page.reload();
    expect(await showsOriginal(page.getByRole('img', { name: 'Edited afterwards', exact: true }))).toBe(true);
    expect((await stored(page)).restoredUrl).toBeUndefined();
  });
}

test('cancelling keeps the enhanced version', async ({ page }) => {
  const { editor } = await seed(page);
  const before = await stored(page);
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain(metadata.fileName);
    await dialog.dismiss();
  });
  await removeButton(editor).click();
  await expect(removeButton(editor)).toBeEnabled();
  expect(await stored(page)).toEqual(before);
});

test('a photo without an enhanced version has nothing to remove', async ({ page }) => {
  const { editor } = await seed(page, { enhanced: false });
  await expect(editor.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  await expect(removeButton(editor)).toHaveCount(0);
});

test('a failed save keeps the enhanced version and allows a retry', async ({ page }) => {
  const { editor } = await seed(page);
  const before = await stored(page);
  await page.evaluate(() => {
    window.originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  page.on('dialog', dialog => dialog.accept());
  await removeButton(editor).click();
  await expect(editor.getByRole('alert')).toContainText('could not be removed');
  expect(await stored(page)).toEqual(before);
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.originalPut; });
  await removeButton(editor).click();
  await expect(editor.getByRole('status').filter({ hasText: 'Enhanced version removed' })).toBeVisible();
});

test('a newer enhanced version from another device is not removed', async ({ page }) => {
  const { editor, original } = await seed(page);
  const newer = await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const canvas = document.createElement('canvas'); canvas.width = 80; canvas.height = 60;
    const image = canvas.toDataURL();
    await storageService.saveAiResult(storageService.archiveKey(), 'enhanced-photo', image, (stored, images) => ({ ...stored, ...images }));
    return image;
  });
  page.once('dialog', dialog => dialog.accept());
  await removeButton(editor).click();
  await expect(editor.getByRole('alert')).toContainText('could not be removed');
  const saved = await stored(page);
  expect(saved.restoredUrl).toBe(newer);
  expect(saved.originalUrl).toBe(original);
  await expect(editor.getByRole('img', { name: 'Main view' })).toHaveAttribute('src', newer);
});

test('Slovak removal works on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { editor } = await seed(page, { language: 'sk' });
  const button = editor.getByRole('button', { name: 'Odstrániť vylepšenú verziu', exact: true });
  await button.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('remove-enhanced-mobile.png') });
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  await expect(editor.getByRole('status').filter({ hasText: 'Vylepšená verzia bola odstránená' })).toBeVisible();
  expect((await stored(page)).restoredUrl).toBeUndefined();
});

test('the enhanced version stays when the original cannot be opened', async ({ page }) => {
  const { editor } = await seed(page);
  const restored = (await stored(page)).restoredUrl;
  await page.evaluate(() => { HTMLImageElement.prototype.decode = () => Promise.reject(new DOMException('Broken', 'EncodingError')); });
  page.once('dialog', dialog => dialog.accept());
  await removeButton(editor).click();
  await expect(editor.getByRole('alert')).toContainText('could not be removed');
  expect((await stored(page)).restoredUrl).toBe(restored);
});
