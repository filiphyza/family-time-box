import { test, expect } from '@playwright/test';

/** A letter of two pages, both red scans restored in green (300×420, the original of page 1 is 300×200). */
async function seed(page, { folder = false, language = 'en' } = {}) {
  await page.goto('/');
  await page.evaluate(async ({ folder, language }) => {
    const { storageService } = await import('/services/storageService.ts');
    if (folder) {
      const archive = await (await navigator.storage.getDirectory()).getDirectoryHandle('restored-page-archive', { create: true });
      window.showDirectoryPicker = async () => archive;
      storageService.saveSettings({ language, storageType: 'filesystem' });
      if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
    } else storageService.saveSettings({ language, storageType: 'local' });
    const image = (color, height = 420) => {
      const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = height;
      const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 300, height);
      return canvas.toDataURL();
    };
    const pages = [await storageService.storeDocumentPage('letter', image('#a02020', 200), '1.png'), await storageService.storeDocumentPage('letter', image('#a02020'), '2.png')];
    await storageService.saveDocument({ id: 'letter', name: 'Letter', uploadDate: 1, senders: [{ name: 'Anna' }], recipients: [], date: '1955', location: 'Trnava', description: 'Harvest', notes: 'Attic', pages });
    window.restorePage = (id, color) => storageService.saveDocumentResult(storageService.archiveKey(), 'letter', image(color), () => {},
      (target, images) => ({ ...target, pages: target.pages.map(item => item.id === id ? { ...item, ...images } : item) }));
    await storageService.loadDocuments();
    for (const { id } of pages) await window.restorePage(id, '#208020');
  }, { folder, language });
  await page.reload();
  await page.getByRole('button', { name: language === 'sk' ? 'Dokumenty' : 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  return page.getByRole('dialog', { name: language === 'sk' ? 'Údaje o dokumente' : 'Document details', exact: true });
}

const stored = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  if (storageService.getSettings().storageType === 'filesystem') await storageService.restoreFileSystem();
  const [letter] = await storageService.loadDocuments();
  const color = async url => {
    if (!url) return null;
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0, 1, 1);
    const [red, green] = context.getImageData(0, 0, 1, 1).data;
    return red > green ? 'original' : 'restored';
  };
  const { pages, ...details } = letter;
  return { details, pages: await Promise.all(pages.map(async item => ({ aspect: item.aspect, original: await color(item.originalUrl), restored: await color(item.restoredUrl), thumbnail: await color(item.thumbnailUrl) }))) };
});
const RESTORED = { aspect: 0.714, original: 'original', restored: 'restored', thumbnail: 'restored' };
const removeButton = editor => editor.getByRole('button', { name: 'Remove restored version', exact: true });
const toggle = editor => editor.getByRole('button', { name: 'Switch between original and restored' });

for (const folder of [false, true]) {
  test(`removing a restored page returns to its scan and changes nothing else (${folder ? 'folder' : 'browser'})`, async ({ page }, testInfo) => {
    const editor = await seed(page, { folder });
    expect((await stored(page)).pages).toEqual([RESTORED, RESTORED]);
    // An edit that is still being saved must survive.
    await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Latest description');
    await toggle(editor).click(); // looking at the original first must not matter
    await removeButton(editor).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('remove-restored-page.png') });
    page.once('dialog', async dialog => { expect(dialog.message()).toContain('page 1'); await dialog.accept(); });
    await removeButton(editor).click();
    await expect(editor.getByRole('status').filter({ hasText: 'Restored version removed' })).toBeVisible();
    await expect(removeButton(editor)).toHaveCount(0);
    await expect(toggle(editor)).toHaveCount(0);
    await expect(editor.getByRole('button', { name: 'Restore page', exact: true })).toBeEnabled();
    const expected = [{ aspect: 1.5, original: 'original', restored: null, thumbnail: 'original' }, RESTORED];
    // Later edits do not bring it back.
    await editor.getByRole('textbox', { name: 'Internal notes', exact: true }).fill('Cellar'); await editor.getByRole('textbox', { name: 'Internal notes', exact: true }).blur();
    await expect.poll(async () => (await stored(page)).details.notes).toBe('Cellar');
    await page.reload();
    const saved = await stored(page);
    expect(saved.pages).toEqual(expected);
    expect(saved.details).toMatchObject({ name: 'Letter', date: '1955', location: 'Trnava', description: 'Latest description', senders: [{ name: 'Anna' }] });
  });
}

test('cancelling keeps the restored page, and a failed save can be tried again', async ({ page }) => {
  const editor = await seed(page);
  page.once('dialog', dialog => dialog.dismiss());
  await removeButton(editor).click();
  await expect(removeButton(editor)).toBeEnabled();
  expect((await stored(page)).pages).toEqual([RESTORED, RESTORED]);
  page.on('dialog', dialog => dialog.accept());
  await page.evaluate(() => {
    window.originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await removeButton(editor).click();
  await expect(editor.getByRole('alert')).toContainText('could not be removed');
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.originalPut; });
  expect((await stored(page)).pages).toEqual([RESTORED, RESTORED]);
  await removeButton(editor).click();
  await expect(editor.getByRole('status').filter({ hasText: 'Restored version removed' })).toBeVisible();
  expect((await stored(page)).pages[1]).toEqual(RESTORED);
});

test('a newer restoration from another device is not removed', async ({ page }) => {
  const editor = await seed(page);
  const other = await page.context().newPage(); // another tab of the same archive
  await other.goto('/');
  await other.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const [letter] = await storageService.loadDocuments();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 40;
    const context = canvas.getContext('2d'); context.fillStyle = '#208020'; context.fillRect(0, 0, 40, 40);
    await storageService.saveDocumentResult(storageService.archiveKey(), 'letter', canvas.toDataURL(), () => {},
      (target, images) => ({ ...target, pages: target.pages.map(item => item.id === letter.pages[0].id ? { ...item, ...images } : item) }));
  });
  page.once('dialog', dialog => dialog.accept());
  await removeButton(editor).click();
  await expect(editor.getByRole('alert')).toContainText('could not be removed');
  expect((await stored(other)).pages[0]).toEqual({ ...RESTORED, aspect: 1 });
});

test('Slovak removal works on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = await seed(page, { language: 'sk' });
  const button = editor.getByRole('button', { name: 'Odstrániť obnovenú verziu', exact: true });
  await button.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('remove-restored-page-mobile.png') });
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  await expect(editor.getByRole('status').filter({ hasText: 'Obnovená verzia bola odstránená' })).toBeVisible();
});
