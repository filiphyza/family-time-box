import { test, expect } from '@playwright/test';
import UTIF from 'utif2';

const metadata = {
  id: 'replace-photo', fileName: 'family-scan.png', uploadDate: 123456,
  description: 'Family in the garden', location: 'Bratislava', dateOfPhoto: '1976-08',
  people: ['Anna', 'Peter'], tags: ['family', 'garden'],
  faceTags: [{ id: 'anna-face', name: 'Anna', x: 32, y: 45 }], isRestoring: false,
};

const details = photo => {
  const { originalUrl, originalRevision, restoredUrl, thumbnailUrl, thumbnailSource, similarityIndex, otherScans, ...fields } = photo;
  return fields;
};

async function seed(page, folder = false, enhanced = true, more = {}) {
  await page.addInitScript(() => localStorage.setItem('ancestry-lens-gemini-key', 'test-key'));
  await page.goto('/');
  const images = await page.evaluate(async ({ metadata, folder, enhanced, more }) => {
    const { storageService } = await import('/services/storageService.ts');
    if (folder) {
      const root = await navigator.storage.getDirectory();
      const archive = await root.getDirectoryHandle('replace-original-archive', { create: true });
      window.showDirectoryPicker = async () => archive;
      storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
      if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
    }
    const canvas = document.createElement('canvas'); canvas.width = 80; canvas.height = 60;
    const context = canvas.getContext('2d');
    // One print in different tints: the scans can be lined up.
    const image = color => {
      context.fillStyle = color; context.fillRect(0, 0, 80, 60);
      for (const [light, ...place] of [['#fff', 5, 5, 20, 14], ['#000', 30, 8, 12, 30], ['#fff', 50, 20, 22, 9], ['#000', 12, 40, 25, 12], ['#fff', 55, 42, 9, 13]]) { context.fillStyle = light; context.fillRect(...place); }
      return canvas.toDataURL();
    };
    const original = image('#a02020'), restored = image('#208020'), replacement = image('#2040d0');
    await storageService.savePhoto({ ...metadata, ...more, originalUrl: original, ...(enhanced ? { restoredUrl: restored } : {}) });
    await storageService.saveFamilyTree({
      rootId: 'anna', people: [{ id: 'anna', name: 'Anna', avatarPhotoId: metadata.id }], families: [],
    });
    return { original, restored, replacement };
  }, { metadata, folder, enhanced, more });
  await page.reload();
  await page.getByRole('img', { name: metadata.description, exact: true }).click();
  return { editor: page.getByRole('dialog', { name: 'Photo Details', exact: true }), ...images };
}

async function stored(page) {
  return page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    if (storageService.getSettings().storageType === 'filesystem') await storageService.restoreFileSystem();
    const photo = (await storageService.loadPhotos())[0];
    const tree = await storageService.loadFamilyTree();
    const toDataUrl = async source => {
      if (source?.startsWith('blob:')) {
        const blob = await (await fetch(source)).blob();
        return new Promise((resolve, reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob);
        });
      }
      return source;
    };
    return { ...photo, originalUrl: await toDataUrl(photo.originalUrl), restoredUrl: await toDataUrl(photo.restoredUrl),
      thumbnailUrl: await toDataUrl(photo.thumbnailUrl), avatarPhotoId: tree.people[0].avatarPhotoId };
  });
}

const payload = dataUrl => ({ name: 'better-scan.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') });
async function replace(page, editor, file) {
  page.once('dialog', dialog => dialog.accept());
  await editor.locator('input[type=file]').setInputFiles(file);
}

for (const folder of [false, true]) {
  test(`a better scan keeps all metadata, family links and the old scan after reload (${folder ? 'folder' : 'browser'})`, async ({ page }, testInfo) => {
    const { editor, original, restored, replacement } = await seed(page, folder, true, { needsRescan: true });
    if (!folder) {
      await editor.getByRole('button', { name: 'Add a better scan', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('replace-original-desktop.png') });
    }
    // A recent edit must survive even if it was still queued when replacement began.
    const description = 'Latest description before replacement';
    await editor.getByRole('textbox', { name: 'Description', exact: true }).fill(description);
    await replace(page, editor, payload(replacement));
    await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
    await expect(editor.getByRole('img', { name: 'Main view' })).toHaveAttribute('src', folder ? /^blob:/ : replacement);
    await expect(editor.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
    await expect(editor.getByTitle('Toggle Original/Restored')).toHaveCount(0);
    await page.reload();
    const saved = await stored(page);
    const { avatarPhotoId, ...photo } = saved;
    expect(details(photo)).toEqual({ ...metadata, description, fileName: 'better-scan.png', fileDetails: { [photo.originalRevision]: { fileName: 'better-scan.png' } } });
    expect(avatarPhotoId).toBe(metadata.id);
    expect(photo.originalUrl).toBe(replacement);
    expect(photo.restoredUrl).toBeUndefined();
    expect(photo.thumbnailSource).toBe('original');
    expect(photo.thumbnailUrl).toBeTruthy();
    expect(photo.needsRescan).toBeUndefined();
    // The old scan and its enhanced version are still there.
    expect(photo.otherScans).toEqual([expect.objectContaining({ fileName: metadata.fileName, width: 80, height: 60, needsRescan: true })]);
    expect(await page.evaluate(async ({ originalUrl, restoredUrl }) => {
      const { storageService } = await import('/services/storageService.ts');
      const read = async address => { const blob = await (await fetch(await storageService.scanAddress(address))).blob(); return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); }); };
      return [await read(originalUrl), await read(restoredUrl)];
    }, photo.otherScans[0])).toEqual([original, restored]);
  });
}

test('an unrelated picture asks before anything is saved', async ({ page }) => {
  const { editor } = await seed(page);
  const before = await stored(page), other = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 80, height: 60 }), context = canvas.getContext('2d');
    context.fillStyle = '#888'; context.fillRect(0, 0, 80, 60); context.fillStyle = '#fff';
    for (let x = 0; x < 80; x += 8) for (let y = x / 8 % 2 * 8; y < 60; y += 16) context.fillRect(x, y, 8, 8);
    return canvas.toDataURL();
  });
  const question = page.locator('dialog[open]');
  await replace(page, editor, payload(other));
  await expect(question).toContainText('These two pictures could not be lined up');
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Add a better scan', exact: true })).toBeEnabled();
  expect(await stored(page)).toEqual(before);
  await replace(page, editor, payload(other));
  await question.getByRole('button', { name: 'Keep the positions', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
  const saved = await stored(page);
  expect(saved.originalUrl).toBe(other);
  expect(saved.faceTags).toEqual(metadata.faceTags);
});

test('cancelling replacement keeps the original, enhancement, and metadata', async ({ page }) => {
  const { editor } = await seed(page);
  const before = await stored(page);
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain(metadata.fileName);
    expect(dialog.message()).toContain('stay under Scans');
    await dialog.dismiss();
  });
  // Exercise the visible action as well as the underlying file input.
  const chooserPromise = page.waitForEvent('filechooser');
  await editor.getByRole('button', { name: 'Add a better scan', exact: true }).click();
  await (await chooserPromise).setFiles(payload(before.originalUrl));
  expect(await stored(page)).toEqual(before);
  await expect(editor.getByRole('button', { name: 'Re-Restore', exact: true })).toBeEnabled();
});

test('invalid images and failed browser saves leave the old photo intact and allow retry', async ({ page }) => {
  const { editor, replacement } = await seed(page);
  const before = await stored(page);
  await replace(page, editor, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await expect(editor.getByRole('alert')).toContainText('Nothing was lost');
  expect(await stored(page)).toEqual(before);
  await page.evaluate(() => {
    window.originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await replace(page, editor, payload(replacement));
  await expect(editor.getByRole('button', { name: 'Add a better scan', exact: true })).toBeEnabled();
  expect(await stored(page)).toEqual(before);
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.originalPut; });
  await replace(page, editor, payload(replacement));
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
});

test('trying again waits for a running description, like the first try', async ({ page }) => {
  const { editor, replacement } = await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts'), { addScan } = storageService;
    window.tries = 0;
    storageService.addScan = async (...args) => { if (!window.tries++) throw new Error('Test failure'); return addScan.apply(storageService, args); };
  });
  await replace(page, editor, payload(replacement));
  const again = editor.getByRole('button', { name: 'Try again', exact: true });
  await expect(again).toBeVisible();
  let request;
  await page.route('https://generativelanguage.googleapis.com/**', route => { request = route; });
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect.poll(() => Boolean(request)).toBe(true);
  await again.click();
  await page.waitForTimeout(500); // it must also stay away
  expect(await page.evaluate(() => window.tries)).toBe(1);
  page.on('dialog', dialog => dialog.accept());
  await request.abort();
  await expect(editor.getByRole('button', { name: 'Add a better scan', exact: true })).toBeEnabled();
  await again.click();
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
});

test('failed folder commit preserves original bytes, preview, AI version, and metadata', async ({ page }) => {
  const { editor, replacement } = await seed(page, true);
  const before = await stored(page);
  await page.evaluate(() => {
    window.originalCreateWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (...args) {
      if (this.name === 'ancestry_db.json') throw new DOMException('Denied', 'NotAllowedError');
      return window.originalCreateWritable.apply(this, args);
    };
  });
  await replace(page, editor, payload(replacement));
  await expect(editor.getByRole('alert')).toContainText('Nothing was lost');
  const after = await stored(page);
  expect(after).toEqual(before);
  await page.evaluate(() => { FileSystemFileHandle.prototype.createWritable = window.originalCreateWritable; });
  await replace(page, editor, payload(replacement));
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
});

test('replacement supports TIFF and a photo with no AI version', async ({ page }) => {
  const { editor, replacement } = await seed(page, false, false);
  const rgba = Uint8Array.from(await page.evaluate(async source => {
    const image = await createImageBitmap(await (await fetch(source)).blob()), context = new OffscreenCanvas(80, 60).getContext('2d');
    context.drawImage(image, 0, 0);
    // Grain: an edge of one colour would be a broken-off scan.
    return [...context.getImageData(0, 0, 80, 60).data].map((value, at) => at % 4 === 3 ? 255 : Math.min(255, Math.floor(value * 0.8) + at * 7 % 40));
  }, replacement));
  const buffer = Buffer.from(UTIF.encodeImage(rgba, 80, 60));
  await replace(page, editor, { name: 'new-scan.tif', mimeType: 'image/tiff', buffer });
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
  const { avatarPhotoId, ...saved } = await stored(page);
  expect(details(saved)).toEqual({ ...metadata, fileName: saved.fileName, faceTags: saved.faceTags, fileDetails: { [saved.originalRevision]: { fileName: 'new-scan.tif' } } });
  expect(saved.faceTags).toEqual([{ ...metadata.faceTags[0], x: expect.closeTo(32, 0), y: expect.closeTo(45, 0) }]);
  expect(saved.fileName).toMatch(/^new-scan/);
  expect(saved.originalUrl).toMatch(/^data:image\/jpeg;base64,/);
  expect(saved.restoredUrl).toBeUndefined();
});

test('replacement locks editing and navigation while saving, and refreshes an original-only thumbnail', async ({ page }) => {
  const { editor, replacement } = await seed(page, true, false);
  const before = await stored(page);
  await page.evaluate(() => {
    const create = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (...args) {
      if (this.name === 'ancestry_db.json') return new Promise(resolve => {
        window.releaseReplacement = () => {
          FileSystemFileHandle.prototype.createWritable = create;
          return create.apply(this, args).then(resolve);
        };
      });
      return create.apply(this, args);
    };
  });
  await replace(page, editor, payload(replacement));
  await page.waitForFunction(() => Boolean(window.releaseReplacement));
  await expect(editor.getByRole('button', { name: 'Adding the scan…', exact: true })).toBeDisabled();
  await expect(editor.getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
  await expect(editor.getByRole('button', { name: 'Next photo', exact: true })).toBeDisabled();
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toBeDisabled();
  await page.evaluate(() => window.releaseReplacement());
  await expect(editor.getByRole('status').filter({ hasText: 'The new scan is shown now' })).toBeVisible();
  const saved = await stored(page);
  expect(saved.thumbnailUrl).not.toBe(before.thumbnailUrl);
  expect(saved.thumbnailSource).toBe('original');
});

test('analysis from the old image cannot change metadata after replacement', async ({ page }) => {
  const { editor, replacement } = await seed(page);
  let request;
  await page.route('https://generativelanguage.googleapis.com/**', route => { request = route; });
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect.poll(() => Boolean(request)).toBe(true);
  await expect(editor.getByRole('button', { name: 'Add a better scan', exact: true })).toBeDisabled();
  // Returning to the editor remounts it while the previous analysis is pending.
  await editor.getByRole('button', { name: 'View mode', exact: true }).click();
  await page.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Add a better scan', exact: true })).toBeDisabled();
  // So only another device can replace it now.
  await page.evaluate(async image => {
    const { storageService } = await import('/services/storageService.ts');
    const [photo] = await storageService.loadPhotos();
    await storageService.addScan(storageService.archiveKey(), photo, { dataUrl: image, fileName: 'better.png' }, null);
  }, `data:image/png;base64,${payload(replacement).buffer.toString('base64')}`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: /^Close: / }).click();
  await page.getByRole('img', { name: metadata.description, exact: true }).click();
  const told = page.waitForEvent('dialog');
  await request.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ description: 'Stale analysis', location: 'Old place', people_count: 0 }) }] } }],
  }) });
  const dialog = await told;
  expect(dialog.message()).toContain('the original of this photo was replaced meanwhile');
  await dialog.accept();
  await page.unrouteAll({ behavior: 'wait' });
  const { avatarPhotoId, ...saved } = await stored(page);
  expect(details(saved)).toEqual({ ...metadata, fileName: 'better.png' });
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(metadata.description);
});

test('Slovak replacement action works on mobile', async ({ page }, testInfo) => {
  const { replacement } = await seed(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('img', { name: metadata.description, exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Detaily fotky', exact: true });
  await editor.getByRole('button', { name: 'Pridať lepší sken', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('replace-original-mobile.png') });
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('všetky údaje');
    await dialog.accept();
  });
  await editor.locator('input[type=file]').setInputFiles(payload(replacement));
  await expect(editor.getByRole('status').filter({ hasText: 'Zobrazuje sa nový sken' })).toBeVisible();
  expect((await stored(page)).originalUrl).toBe(replacement);
});
