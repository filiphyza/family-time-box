import { test, expect } from '@playwright/test';
import { caption, open, openDocument, openPhoto, restoredImage } from './ai-request-fixtures.mjs';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CHARGED = 'may still have been accepted and charged';

/** Every POST waits in `calls` until the test answers it; the page's dialogs are accepted and kept in `dialogs`. */
const start = async (page, context, options) => {
  const calls = [], dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); return dialog.accept(); });
  const paid = await open(page, context, () => new Promise(answer => calls.push(answer)), undefined, { restoration: 'gemini', ...options });
  return { calls, dialogs, paid };
};
const describeButton = editor => editor.getByRole('button', { name: 'Describe with AI', exact: true });
const analyzing = editor => editor.getByRole('button', { name: 'Analyzing...', exact: true });
const description = editor => editor.getByRole('textbox', { name: 'Description', exact: true });
const close = async (page, editor) => { await page.keyboard.press('Escape'); await expect(editor).toHaveCount(0); };
const reloadArchive = async page => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: /^Close: / }).click();
};
const storedPhotos = page => page.evaluate(async () => {
  const { storageService } = await import('/services/storageService.ts');
  return (await storageService.loadPhotos()).map(({ id, description, restoredUrl }) => ({ id, description, restored: Boolean(restoredUrl) }));
});

// How a view is left and opened again while its request runs.
const editors = { photo: openPhoto, document: openDocument };
const restoreButton = { photo: ['Restore & Colorize', 'Restore & Colorize', 'Re-Restore'], document: ['Restore page', 'Restoring...', 'Restore page again'] };

for (const kind of ['photo', 'document']) {
  test(`a description goes on while its ${kind} is closed, and is not ordered twice`, async ({ page, context }) => {
    const { calls, dialogs, paid } = await start(page, context);
    let editor = await editors[kind](page);
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
    editor = await editors[kind](page);
    await expect(analyzing(editor)).toBeDisabled();
    await expect(editor.getByRole('button', { name: `Delete ${kind}`, exact: true })).toBeDisabled();
    calls[0]({ json: caption('Paid once.') });
    await expect(description(editor)).toHaveValue('Paid once.');
    await expect(describeButton(editor)).toBeEnabled();
    expect(paid).toHaveLength(1);
    expect(dialogs).toEqual([]);
  });

  test(`a restoration goes on while its ${kind} is closed, and is not ordered twice`, async ({ page, context }) => {
    const { calls, dialogs, paid } = await start(page, context);
    const [idle, busy, done] = restoreButton[kind];
    let editor = await editors[kind](page);
    await editor.getByRole('button', { name: idle, exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
    editor = await editors[kind](page);
    await expect(editor.getByRole('button', { name: busy, exact: true })).toBeDisabled();
    calls[0]({ json: restoredImage(PIXEL) });
    await expect(editor.getByRole('button', { name: done, exact: true })).toBeEnabled();
    expect(paid).toHaveLength(1);
    expect(dialogs).toEqual([]);
  });

  test(`why a request failed is still shown when its ${kind} is opened again`, async ({ page, context }) => {
    const { calls, dialogs } = await start(page, context, { restoration: 'flux' });
    const [idle] = restoreButton[kind];
    let editor = await editors[kind](page);
    await editor.getByRole('button', { name: idle, exact: true }).click();
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(2);
    await close(page, editor);
    calls[0]();
    calls[1]({ status: 429, json: { error: { code: 429, message: 'Quota', status: 'RESOURCE_EXHAUSTED' } } });
    await expect.poll(() => dialogs.length).toBe(2);
    // The name says which photo or document it is about.
    for (const message of dialogs) expect(message).toMatch(kind === 'photo' ? /^photo\.png\n/ : /^letter-1\.png\n/);
    editor = await editors[kind](page);
    await expect(editor.getByRole('alert').filter({ hasText: CHARGED })).toBeVisible();
    await expect(editor.getByRole('alert').filter({ hasText: 'Gemini quota exceeded' })).toBeVisible();
    // It goes away with the next attempt.
    await editor.getByRole('button', { name: idle, exact: true }).click();
    await expect(editor.getByRole('alert').filter({ hasText: CHARGED })).toHaveCount(0);
  });

  test(`loading the archive again does not lose or repeat the restoration of a ${kind}`, async ({ page, context }) => {
    const { calls, dialogs, paid } = await start(page, context);
    const [idle, busy, done] = restoreButton[kind];
    let editor = await editors[kind](page);
    await editor.getByRole('button', { name: idle, exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    await reloadArchive(page);
    editor = await editors[kind](page);
    await expect(editor.getByRole('button', { name: busy, exact: true })).toBeDisabled();
    await close(page, editor);

    // The result arrives while nothing is loaded; the first load even fails, as when signed out or offline.
    await page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      const { loadPhotos, loadDocuments } = storageService;
      storageService.loadPhotos = storageService.loadDocuments = async () => { throw new Error('Offline'); };
      window.online = () => Object.assign(storageService, { loadPhotos, loadDocuments });
    });
    await reloadArchive(page);
    calls[0]({ json: restoredImage(PIXEL) });
    await page.waitForTimeout(1000);
    await page.evaluate(() => window.online());
    await reloadArchive(page);
    editor = await editors[kind](page);
    await expect(editor.getByRole('button', { name: done, exact: true })).toBeEnabled();
    expect(paid).toHaveLength(1);
    expect(dialogs).toEqual([]);
  });
}

test('two photos are described at once, and each gets its own text', async ({ page, context }) => {
  const { calls, paid } = await start(page, context, { photos: ['first', 'second'] });
  const editor = await openPhoto(page);
  await describeButton(editor).click();
  await expect.poll(() => calls.length).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect(describeButton(editor)).toBeEnabled();
  await describeButton(editor).click();
  await expect.poll(() => calls.length).toBe(2);
  await page.keyboard.press('ArrowLeft');
  await expect(analyzing(editor)).toBeDisabled();
  // From the viewer back to the editor.
  await editor.getByRole('button', { name: 'View mode', exact: true }).click();
  await page.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
  await expect(analyzing(editor)).toBeDisabled();
  calls[1]({ json: caption('Second.') });
  await expect.poll(async () => (await storedPhotos(page)).find(photo => photo.id === 'second').description).toBe('Second.');
  await expect(description(editor)).toHaveValue('');
  calls[0]({ json: caption('First.') });
  await expect(description(editor)).toHaveValue('First.');
  expect(paid).toHaveLength(2);
});

test('two pages of a document are restored at once', async ({ page, context }) => {
  const { calls } = await start(page, context, { pages: 2 });
  const editor = await openDocument(page);
  await editor.getByRole('button', { name: 'Restore page', exact: true }).click();
  await editor.getByRole('button', { name: 'Next page', exact: true }).first().click();
  await editor.getByRole('button', { name: 'Restore page', exact: true }).click();
  await expect.poll(() => calls.length).toBe(2);
  for (const call of calls) call({ json: restoredImage(PIXEL) });
  await expect(editor.getByRole('button', { name: 'Restore page again', exact: true })).toBeEnabled();
  await editor.getByRole('button', { name: 'Previous page', exact: true }).first().click();
  await expect(editor.getByRole('button', { name: 'Restore page again', exact: true })).toBeEnabled();
});

test('the shared layer refuses a second request for the same target', async ({ page, context }) => {
  await start(page, context);
  expect(await page.evaluate(async () => {
    const { aiTarget, runAiRequest } = await import('/services/aiRequests.ts');
    const { hasUnsavedWork } = await import('/utils/unsavedWork.ts');
    const started = [];
    let finish;
    const run = (target, fails = false) => runAiRequest({ target, name: 'x', explain: () => 'Failed', work: () => {
      started.push(target);
      if (fails) throw new Error('At once');
      return new Promise(resolve => { finish = resolve; });
    } });
    const one = aiTarget('describe', 'one'), two = aiTarget('describe', 'two');
    const first = run(one);
    const second = await run(one);
    const other = await run(two, true);
    const again = await run(two, true); // a failure ends the first one
    const unsaved = hasUnsavedWork();
    finish();
    return { same: await first, second, other, again, unsaved, after: hasUnsavedWork(), started: started.length };
  })).toEqual({ same: true, second: false, other: false, again: false, unsaved: true, after: false, started: 3 });
});

test('a restoration that was running when the tab was closed does not block the photo for good', async ({ page, context }) => {
  const { calls } = await start(page, context);
  let editor = await openPhoto(page);
  await editor.getByRole('button', { name: 'Restore & Colorize', exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  await page.waitForTimeout(500); // until everything is stored
  await page.reload();
  editor = await openPhoto(page);
  await expect(editor.getByRole('button', { name: 'Restore & Colorize', exact: true })).toBeEnabled();
  await expect(editor.getByRole('button', { name: 'Delete photo', exact: true })).toBeEnabled();
});

test('a result for a photo that was deleted meanwhile does not bring it back', async ({ page, context }) => {
  const { calls, dialogs } = await start(page, context, { photos: ['first', 'second'] });
  const editor = await openPhoto(page);
  await editor.getByRole('button', { name: 'Restore & Colorize', exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  await close(page, editor);
  await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.deletePhoto('first')); // as another device would
  await reloadArchive(page);
  await expect(page.locator('main img')).toHaveCount(1);
  calls[0]({ json: restoredImage(PIXEL) });
  await expect.poll(() => dialogs).toEqual([expect.stringContaining('first.png\n\nThe AI finished, but its result could not be used')]);
  expect(await storedPhotos(page)).toEqual([{ id: 'second', description: '', restored: false }]);
});

test('a result is not saved into another archive that has a photo with the same id', async ({ page, context }) => {
  const { calls, dialogs } = await start(page, context);
  const editor = await openPhoto(page);
  await describeButton(editor).click();
  await expect.poll(() => calls.length).toBe(1);
  await close(page, editor);
  await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle('other', { create: true });
    window.showDirectoryPicker = async () => handle;
    const { storageService } = await import('/services/storageService.ts');
    const [photo] = await storageService.loadPhotos();
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    await storageService.connectFileSystem();
    await storageService.savePhoto(photo);
  });
  await reloadArchive(page);
  const other = await openPhoto(page);
  await expect(describeButton(other)).toBeEnabled();
  calls[0]({ json: caption('For the first archive.') });
  await expect.poll(() => dialogs).toEqual([expect.stringContaining('its result could not be used')]);
  await expect(description(other)).toHaveValue('');
});

test('in a folder archive a result finds its photo after the folder is read again', async ({ page, context }) => {
  const { calls, dialogs } = await start(page, context);
  await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle('folder', { create: true });
    window.showDirectoryPicker = async () => handle;
    const { storageService } = await import('/services/storageService.ts');
    const [photo] = await storageService.loadPhotos();
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    await storageService.connectFileSystem();
    await storageService.savePhoto(photo);
  });
  await reloadArchive(page);
  let editor = await openPhoto(page);
  await editor.getByRole('button', { name: 'Restore & Colorize', exact: true }).click();
  await describeButton(editor).click();
  await expect.poll(() => calls.length).toBe(2);
  await close(page, editor);
  await reloadArchive(page);
  editor = await openPhoto(page);
  await expect(analyzing(editor)).toBeDisabled();
  calls[0]({ json: restoredImage(PIXEL) });
  calls[1]({ json: caption('Found again.') });
  await expect(editor.getByRole('button', { name: 'Re-Restore', exact: true })).toBeEnabled();
  await expect(description(editor)).toHaveValue('Found again.');
  expect(dialogs).toEqual([]);
});

for (const kind of ['photo', 'document']) {
  test(`text typed meanwhile wins, and the paid description is still shown: ${kind}`, async ({ page, context }) => {
    const { calls } = await start(page, context);
    let editor = await editors[kind](page);
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(1);
    await description(editor).fill('Typed by the family.');
    await close(page, editor);
    calls[0]({ json: caption('Paid for.') });
    editor = await editors[kind](page);
    await expect(editor.getByRole('alert')).toContainText('Paid for.');
    await expect(description(editor)).toHaveValue('Typed by the family.');
  });

  test(`a result that cannot be saved says so although its ${kind} is closed`, async ({ page, context }) => {
    const { calls, dialogs } = await start(page, context);
    const editor = await editors[kind](page);
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
    calls[0]({ json: caption('Paid for.') });
    await expect.poll(() => dialogs).toEqual([expect.stringContaining('Changes could not be saved')]);
    await expect(description(await editors[kind](page))).toHaveValue('Paid for.');
  });
}
