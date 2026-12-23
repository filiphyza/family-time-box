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

/** The first record of a kind exactly as it is stored. */
const browserRecord = (page, kind) => page.evaluate(async kind => {
  const db = await new Promise(resolve => { indexedDB.open(kind === 'photo' ? 'ancestry-lens-archive' : 'ancestry-lens-documents').onsuccess = event => resolve(event.target.result); });
  const records = await new Promise(resolve => { db.transaction(`${kind}s`).objectStore(`${kind}s`).getAll().onsuccess = event => resolve(event.target.result); });
  db.close();
  return records[0];
}, kind);
const folderRecord = (page, name, kind = 'photo') => page.evaluate(async ({ name, kind }) => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
  const { readArchiveFile } = await import('/tests/archive-file.mjs');
  return (await readArchiveFile(await folder.getFileHandle(kind === 'photo' ? 'ancestry_db.json' : 'ancestry_documents.json')))[0];
}, { name, kind });
/** Opens a folder with copies of the photo and the document in browser storage: same ids and, as in copied or old archives, same revision. */
const useFolder = (page, name, changes = {}) => page.evaluate(async ({ name, changes }) => {
  const { storageService } = await import('/services/storageService.ts');
  storageService.saveSettings({ language: 'en', storageType: 'local' });
  const [photo] = await storageService.loadPhotos();
  const [document] = await storageService.loadDocuments();
  const scans = await Promise.all(document.pages.map(async page => {
    const image = await (await fetch(page.originalUrl)).blob();
    return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve([reader.result, page.fileName]); reader.readAsDataURL(image); });
  }));
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  window.showDirectoryPicker = async () => folder;
  storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
  if (!await storageService.connectFileSystem()) throw new Error('Could not open the test folder');
  await storageService.savePhoto({ ...photo, ...changes });
  const pages = [];
  for (const [image, fileName] of scans) pages.push(await storageService.storeDocumentPage(document.id, image, fileName));
  await storageService.saveDocument({ ...document, pages });
  const file = await folder.getFileHandle('ancestry_db.json');
  const { readArchiveFile } = await import('/tests/archive-file.mjs');
  const records = await readArchiveFile(file);
  records[0].originalRevision = photo.originalRevision;
  const writer = await file.createWritable(); await writer.write(JSON.stringify(records)); await writer.close();
  await storageService.loadPhotos();
}, { name, changes });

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
    await expect.poll(() => calls.length).toBe(1); // the first click's request, before the second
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
    const run = (target, fails = false) => runAiRequest({ target, name: 'x', explain: () => 'Failed', deliver: async () => {}, keep: () => ({}), order: () => {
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
  const { calls, dialogs, paid } = await start(page, context);
  const editor = await openPhoto(page);
  await describeButton(editor).click();
  await expect.poll(() => calls.length).toBe(1);
  await close(page, editor);
  await useFolder(page, 'other');
  await reloadArchive(page);
  const other = await openPhoto(page);
  await expect(describeButton(other)).toBeEnabled();
  calls[0]({ json: caption('For the first archive.') });
  await expect.poll(() => dialogs).toEqual([expect.stringMatching(/another archive was opened meanwhile[^]*For the first archive\./)]);
  await expect(description(other)).toHaveValue('');
  await close(page, other);
  expect((await folderRecord(page, 'other')).description).toBe('');
  // Back in the first archive the result is still there, and saving it costs nothing.
  await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.saveSettings({ language: 'en', storageType: 'local' }));
  await reloadArchive(page);
  const first = await openPhoto(page);
  await expect(first.getByRole('alert')).toContainText('For the first archive.');
  await first.getByRole('button', { name: 'Save the result', exact: true }).click();
  await expect(description(first)).toHaveValue('For the first archive.');
  await expect(first.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await storedPhotos(page))[0].description).toBe('For the first archive.');
  expect(paid).toHaveLength(1);
});

for (const chosen of ['other', 'folder', null]) {
  test(`a result that arrives while a folder is being chosen waits; then ${chosen === null ? 'nothing' : chosen === 'other' ? 'another' : 'the same one'} is chosen`, async ({ page, context }) => {
    const { calls, dialogs, paid } = await start(page, context);
    await useFolder(page, 'other', { notes: 'Other notes' });
    await useFolder(page, 'folder', { notes: 'Folder notes', people: ['Folder Person'] });
    await reloadArchive(page);
    const editor = await openPhoto(page);
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    // Browser storage is opened in between; its copy of the photo has the same id and revision.
    await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.saveSettings({ language: 'en', storageType: 'local' }));
    await reloadArchive(page);
    await expect(page.locator('main img')).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.evaluate(async () => {
      window.showDirectoryPicker = () => new Promise((resolve, reject) => { window.choose = async name =>
        name ? resolve(await (await navigator.storage.getDirectory()).getDirectoryHandle(name)) : reject(new DOMException('Cancelled', 'AbortError')); });
      const { storageService } = await import('/services/storageService.ts');
      storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
      window.chosen = storageService.connectFileSystem();
    });
    calls[0]({ json: caption('Paid for.') });
    await page.waitForTimeout(1000);
    for (const [name, notes] of [['folder', 'Folder notes'], ['other', 'Other notes']]) expect(await folderRecord(page, name)).toMatchObject({ notes, description: '' });
    expect(dialogs).toEqual([]);
    await page.evaluate(async name => { await window.choose(name); await window.chosen; }, chosen);
    await page.getByRole('button', { name: /^Close: / }).click();
    if (chosen === 'other') await expect.poll(() => dialogs).toEqual([expect.stringContaining('another archive was opened meanwhile')]);
    else await expect.poll(async () => (await folderRecord(page, 'folder')).description).toBe('Paid for.');
    expect(await folderRecord(page, 'folder')).toMatchObject({ notes: 'Folder notes', people: ['Folder Person'], description: chosen === 'other' ? '' : 'Paid for.' });
    expect(await folderRecord(page, 'other')).toMatchObject({ notes: 'Other notes', description: '' });
    expect((await browserRecord(page, 'photo')).description).toBe('');
    expect(paid).toHaveLength(1);
  });
}

test('an edit of a photo that was not loaded from the open archive is refused', async ({ page, context }) => {
  await start(page, context);
  await useFolder(page, 'folder', { notes: 'Folder notes' });
  expect(await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const [photo] = await storageService.loadPhotos();
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    return storageService.savePhoto({ ...photo, description: 'Typed' }, photo).then(() => 'saved', error => error.message);
  })).toBe('This photo was not loaded from the open archive.');
  expect(await folderRecord(page, 'folder')).toMatchObject({ notes: 'Folder notes', description: '' });
});

// What another device saves while the request runs wins; the paid result stays with the request.
for (const storage of ['browser', 'folder']) {
  const setUp = async (page, context, options) => {
    const started = await start(page, context, options);
    if (storage === 'folder') { await useFolder(page, 'folder'); await reloadArchive(page); }
    const read = kind => storage === 'folder' ? folderRecord(page, 'folder', kind) : browserRecord(page, kind);
    const elsewhere = (kind, change) => page.evaluate(async ({ storage, kind, change }) => {
      const apply = record => { for (const [path, value] of Object.entries(change)) {
        const keys = path.split('.'); const last = keys.pop();
        keys.reduce((target, key) => target[key], record)[last] = value;
      } return record; };
      if (storage === 'folder') {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('folder');
        const file = await folder.getFileHandle(kind === 'photo' ? 'ancestry_db.json' : 'ancestry_documents.json');
        const { readArchiveFile } = await import('/tests/archive-file.mjs');
        const records = await readArchiveFile(file); apply(records[0]);
        const writer = await file.createWritable(); await writer.write(JSON.stringify(records)); await writer.close();
        return;
      }
      const db = await new Promise(resolve => { indexedDB.open(kind === 'photo' ? 'ancestry-lens-archive' : 'ancestry-lens-documents').onsuccess = event => resolve(event.target.result); });
      await new Promise(resolve => {
        const transaction = db.transaction(`${kind}s`, 'readwrite'); const store = transaction.objectStore(`${kind}s`);
        store.getAll().onsuccess = event => store.put(apply(event.target.result[0]));
        transaction.oncomplete = resolve;
      });
      db.close();
    }, { storage, kind, change });
    return { ...started, read, elsewhere };
  };

  for (const kind of ['photo', 'document']) {
    test(`${storage}: a description written elsewhere is kept, and the paid one is shown: ${kind}`, async ({ page, context }) => {
      const { calls, dialogs, read, elsewhere } = await setUp(page, context);
      let editor = await editors[kind](page);
      await describeButton(editor).click();
      await expect.poll(() => calls.length).toBe(1);
      await close(page, editor);
      await elsewhere(kind, { description: 'Family text', location: 'Family place' });
      calls[0]({ json: caption('Paid for.') });
      await expect.poll(() => dialogs).toEqual([expect.stringMatching(/text written meanwhile was kept[^]*Paid for\./)]);
      expect(await read(kind)).toMatchObject({ description: 'Family text', location: 'Family place' });
      editor = await editors[kind](page);
      await expect(editor.getByRole('alert')).toContainText('Paid for.');
      if (kind === 'photo') await expect(description(editor)).toHaveValue('Family text');
    });

    test(`${storage}: a restoration made elsewhere is kept, and the paid one is shown: ${kind}`, async ({ page, context }) => {
      const { calls, dialogs, read, elsewhere } = await setUp(page, context);
      let editor = await editors[kind](page);
      await editor.getByRole('button', { name: restoreButton[kind][0], exact: true }).click();
      await expect.poll(() => calls.length).toBe(1);
      await close(page, editor);
      const field = kind === 'photo' ? 'restoredUrl' : 'pages.0.restoredUrl';
      await elsewhere(kind, { [field]: 'images/newer.png' });
      calls[0]({ json: restoredImage(PIXEL) });
      await expect.poll(() => dialogs).toEqual([expect.stringContaining('Another restoration was saved meanwhile')]);
      const record = await read(kind);
      expect((kind === 'photo' ? record : record.pages[0]).restoredUrl).toBe('images/newer.png');
      editor = await editors[kind](page);
      await expect(editor.getByRole('img', { name: 'Result that was not saved', exact: true })).toHaveAttribute('src', `data:image/png;base64,${PIXEL}`);
      await expect(editor.getByRole('alert').getByRole('link')).toHaveAttribute('download', /restored/);
    });

    test(`${storage}: a result changes nothing else in the stored ${kind}`, async ({ page, context }) => {
      const { calls, dialogs, read, elsewhere } = await setUp(page, context);
      const editor = await editors[kind](page);
      await describeButton(editor).click();
      await expect.poll(() => calls.length).toBe(1); // the first click's request, before the second
      await editor.getByRole('button', { name: restoreButton[kind][0], exact: true }).click();
      await expect.poll(() => calls.length).toBe(2);
      await elsewhere(kind, { notes: 'Notes from elsewhere', dateOfPhoto: '1970' });
      calls[0]({ json: caption('Paid for.') });
      calls[1]({ json: restoredImage(PIXEL) });
      await expect(description(editor)).toHaveValue('Paid for.');
      await expect(editor.getByRole('button', { name: restoreButton[kind][2], exact: true })).toBeEnabled();
      const record = await read(kind);
      expect(record).toMatchObject({ notes: 'Notes from elsewhere', dateOfPhoto: '1970', description: 'Paid for.' });
      expect((kind === 'photo' ? record : record.pages[0]).restoredUrl).toMatch(storage === 'folder' ? /^images\// : kind === 'photo' ? /^data:/ : /^letter\/restored_/);
      expect(dialogs).toEqual([]);
      // Typing afterwards goes on from there.
      await description(editor).fill('Typed.');
      await expect.poll(async () => (await read(kind)).description).toBe('Typed.');
      expect(await read(kind)).toEqual({ ...record, description: 'Typed.' });
    });
  }

  test(`${storage}: a restoration of an original that was replaced elsewhere is not saved`, async ({ page, context }) => {
    const { calls, dialogs, read, elsewhere } = await setUp(page, context);
    const editor = await openPhoto(page);
    await editor.getByRole('button', { name: 'Restore & Colorize', exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    await close(page, editor);
    await elsewhere('photo', { originalRevision: 'newer' });
    calls[0]({ json: restoredImage(PIXEL) });
    await expect.poll(() => dialogs).toEqual([expect.stringContaining('the original of this photo was replaced meanwhile')]);
    expect((await read('photo')).restoredUrl).toBeFalsy();
  });

  test(`${storage}: a page added elsewhere stays when a restored page is saved`, async ({ page, context }) => {
    const { calls, dialogs, read, elsewhere } = await setUp(page, context);
    const editor = await openDocument(page);
    await editor.getByRole('button', { name: 'Restore page', exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    const [first] = (await read('document')).pages;
    // In front, so that a result saved by position would be found out.
    await elsewhere('document', { pages: [{ ...first, id: 'added', fileName: 'added.png' }, first] });
    calls[0]({ json: restoredImage(PIXEL) });
    await expect(editor.getByRole('button', { name: 'Restore page again', exact: true })).toBeEnabled();
    const { pages } = await read('document');
    expect(pages.map(({ fileName, restoredUrl }) => [fileName, Boolean(restoredUrl)])).toEqual([['added.png', false], ['letter-1.png', true]]);
    expect(dialogs).toEqual([]);
  });

  const ways = storage === 'browser' ? ['another archive in between'] : ['another archive in between', 'the same folder chosen again'];
  for (const way of ways) for (const newer of [false, true]) {
    test(`${storage}: a page restored before is restored again, ${way}: ${newer ? 'a newer restoration still wins' : 'the result is saved'}`, async ({ page, context }) => {
      const { calls, dialogs, paid, read, elsewhere } = await setUp(page, context);
      const openArchive = async name => {
        await page.evaluate(async name => {
          const { storageService } = await import('/services/storageService.ts');
          storageService.saveSettings({ language: 'en', storageType: name === 'browser' ? 'local' : 'filesystem' });
          if (name === 'browser') return;
          const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
          window.showDirectoryPicker = async () => folder;
          await storageService.connectFileSystem();
        }, name);
        await reloadArchive(page);
      };
      let editor = await openDocument(page);
      await editor.getByRole('button', { name: 'Restore page', exact: true }).click();
      await expect.poll(() => calls.length).toBe(1);
      calls[0]({ json: restoredImage(PIXEL) });
      await editor.getByRole('button', { name: 'Restore page again', exact: true }).click();
      await expect.poll(() => calls.length).toBe(2);
      await close(page, editor);
      const before = (await read('document')).pages[0].restoredUrl;
      expect(before).toBeTruthy();
      if (way === 'another archive in between') {
        await openArchive('empty');
        calls[1]({ json: restoredImage(PIXEL) });
        await expect.poll(() => dialogs).toEqual([expect.stringContaining('another archive was opened meanwhile')]);
      }
      if (newer) await elsewhere('document', { 'pages.0.restoredUrl': 'images/newer.png' });
      await openArchive(storage);
      if (way !== 'another archive in between') calls[1]({ json: restoredImage(PIXEL) });
      editor = await openDocument(page);
      if (way === 'another archive in between') await editor.getByRole('button', { name: 'Save the result', exact: true }).click();
      if (newer) {
        await expect.poll(() => dialogs.at(-1)).toContain('Another restoration was saved meanwhile');
        expect((await read('document')).pages[0].restoredUrl).toBe('images/newer.png');
      } else {
        await expect.poll(async () => (await read('document')).pages[0].restoredUrl).not.toBe(before);
        await expect(editor.getByRole('button', { name: 'Restore page again', exact: true })).toBeEnabled();
        await expect(editor.getByRole('alert')).toHaveCount(0);
        expect(dialogs).toHaveLength(way === 'another archive in between' ? 1 : 0);
      }
      expect(paid).toHaveLength(2);
    });
  }
}

// The app checks the archive before it orders the write; these switch it after that.
for (const kind of ['photo', 'document']) {
  test(`a result already handed to storage is not written into an archive opened meanwhile: ${kind}`, async ({ page, context }) => {
    await start(page, context);
    await useFolder(page, 'folder');
    const records = async () => [await browserRecord(page, kind), await folderRecord(page, 'folder', kind)];
    const before = await records();
    expect(await page.evaluate(async ({ kind, image }) => {
      const { storageService } = await import('/services/storageService.ts');
      let release;
      storageService.writeQueue = new Promise(resolve => { release = resolve; }); // a slow write before it
      const archive = storageService.archiveKey();
      const saved = kind === 'photo'
        ? storageService.saveAiResult(archive, 'photo', null, stored => ({ ...stored, description: 'Wrong place' }))
        // Switched while the preview of the page is made.
        : storageService.saveDocumentResult(archive, 'letter', image, () => {}, document => ({ ...document, description: 'Wrong place' }));
      const outcome = saved.then(() => 'saved', error => error.message);
      storageService.saveSettings({ language: 'en', storageType: 'local' });
      release();
      return outcome;
    }, { kind, image: `data:image/png;base64,${PIXEL}` })).toBe('Another archive is open.');
    expect(await records()).toEqual(before);
  });
}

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
  await expect.poll(() => calls.length).toBe(1); // the first click's request, before the second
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

  test(`a result that cannot be saved is kept and saved later without paying again: ${kind}`, async ({ page, context }) => {
    const { calls, dialogs, paid } = await start(page, context);
    let editor = await editors[kind](page);
    await describeButton(editor).click();
    await expect.poll(() => calls.length).toBe(1);
    await editor.getByRole('button', { name: restoreButton[kind][0], exact: true }).click();
    await expect.poll(() => calls.length).toBe(2);
    await close(page, editor);
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); };
      window.free = () => { IDBObjectStore.prototype.put = put; };
    });
    calls[0]({ json: caption('Paid for.') });
    calls[1]({ json: restoredImage(PIXEL) });
    await expect.poll(() => dialogs).toEqual([expect.stringContaining('its result could not be saved'), expect.stringContaining('its result could not be saved')]);
    expect(await page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork())).toBe(true); // a reload asks first
    await page.evaluate(() => window.free());
    editor = await editors[kind](page);
    await expect(description(editor)).toHaveValue('');
    await expect(editor.getByRole('alert').filter({ hasText: 'Paid for.' })).toBeVisible();
    await expect(editor.getByRole('img', { name: 'Result that was not saved', exact: true })).toBeVisible();
    for (const left of [1, 0]) {
      await editor.getByRole('button', { name: 'Save the result', exact: true }).first().click();
      await expect(editor.getByRole('button', { name: 'Save the result', exact: true })).toHaveCount(left);
    }
    await expect(description(editor)).toHaveValue('Paid for.');
    // The button goes as soon as saving starts.
    await expect.poll(() => page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork())).toBe(false);
    const record = await browserRecord(page, kind);
    expect(record.description).toBe('Paid for.');
    expect((kind === 'photo' ? record : record.pages[0]).restoredUrl).toBeTruthy();
    expect(paid).toHaveLength(2);
  });
}
