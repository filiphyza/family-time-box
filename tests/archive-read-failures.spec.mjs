import { test, expect } from '@playwright/test';

// A folder archive is rewritten as a whole with every change: a file that cannot be read must never count as an empty one.

const PHOTOS = 'ancestry_db.json', TREE = 'ancestry_family_tree.json', DOCUMENTS = 'ancestry_documents.json';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test.beforeEach(async ({ context }) => {
  await context.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname), route => route.abort());
  await context.addInitScript(() => {
    const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('read-failures', { create: true });
    const getFile = FileSystemFileHandle.prototype.getFile;
    const names = async directory => { const found = []; for await (const name of directory.keys()) found.push(name); return found.sort(); };
    window.archive = {
      folder, locked: {},
      names: async () => names(await folder()),
      text: async name => (await getFile.call(await (await folder()).getFileHandle(name))).text(),
      write: async (name, text) => {
        const writer = await (await (await folder()).getFileHandle(name, { create: true })).createWritable();
        await writer.write(text); await writer.close();
      },
      // The same as another program does while it replaces the file.
      hide: async name => (await (await folder()).getFileHandle(name)).move(`${name}.away`),
      show: async name => (await (await folder()).getFileHandle(`${name}.away`)).move(name),
    };
    // `locked`: how many more reads of a file fail.
    FileSystemFileHandle.prototype.getFile = async function () {
      if (window.archive.locked[this.name] > 0) { window.archive.locked[this.name]--; throw new DOMException('Locked by another program', 'NotReadableError'); }
      return getFile.call(this);
    };
    window.showDirectoryPicker = folder;
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    window.addDocument = async id => {
      const { storageService } = await import('/services/storageService.ts');
      const pages = [await storageService.storeDocumentPage(id, png, 'page.png')];
      await storageService.saveDocument({ id, pages, uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' });
    };
    window.newPhoto = id => ({ id, fileName: `${id}.png`, originalUrl: png, uploadDate: 1, description: `Photo ${id}`, people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false });
  });
});

const connect = async page => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    if (!await storageService.connectFileSystem()) throw new Error('Could not open the test folder');
  });
};
/** What a file holds, read in turn with the app's own writes: while the app replaces a file, it cannot be read. */
const settled = (page, name) => page.evaluate(async name => {
  const { readArchiveFile } = await import('/tests/archive-file.mjs');
  return readArchiveFile({ getFile: async () => (await (await window.archive.folder()).getFileHandle(name)).getFile() });
}, name);
/** A folder with three photos, open and loaded. */
const seed = async page => {
  await connect(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    for (const id of ['one', 'two', 'three']) await storageService.savePhoto(window.newPhoto(id));
    await storageService.loadPhotos();
  });
};
const stored = page => page.evaluate(async name => JSON.parse(await window.archive.text(name)).map(photo => photo.id).sort(), PHOTOS);
const failure = page => page.getByRole('alert').filter({ hasText: 'The photos could not be loaded.' });
const upload = async (page, name = 'added.png') => {
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
};

/** How the file fails, and how it is repaired from its content before. */
const failures = {
  locked: { start: name => { window.archive.locked[name] = Infinity; }, end: ([name]) => { window.archive.locked[name] = 0; } },
  missing: { start: name => window.archive.hide(name), end: ([name]) => window.archive.show(name) },
  damaged: { start: name => window.archive.write(name, '{broken'), end: ([name, before]) => window.archive.write(name, before) },
  truncated: { start: async name => window.archive.write(name, (await window.archive.text(name)).slice(0, -40)), end: ([name, before]) => window.archive.write(name, before) },
  emptied: { start: name => window.archive.write(name, ''), end: ([name, before]) => window.archive.write(name, before) },
};

for (const [kind, { start, end }] of Object.entries(failures)) {
  test(`every load and save fails and changes nothing while the photo file is ${kind}`, async ({ page }) => {
    test.setTimeout(60000); // each attempt waits about a second for the file
    await seed(page);
    // The page knows the photos from before the failure.
    const before = await page.evaluate(async name => {
      const { storageService } = await import('/services/storageService.ts');
      window.shown = (await storageService.loadPhotos()).find(photo => photo.id === 'two').originalUrl;
      return window.archive.text(name);
    }, PHOTOS);
    await page.evaluate(start, PHOTOS);
    const run = () => page.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      const files = async () => {
        const { locked } = window.archive; window.archive.locked = {};
        const content = {};
        for (const name of await window.archive.names()) if (name.startsWith('ancestry_db')) content[name] = await window.archive.text(name);
        window.archive.locked = locked;
        return JSON.stringify(content);
      };
      const known = window.newPhoto('two');
      const work = {
        load: () => storageService.loadPhotos(),
        upload: () => storageService.savePhoto(window.newPhoto('added')),
        edit: () => storageService.savePhoto({ ...known, originalUrl: window.shown, description: 'Edited' }, { ...known, originalUrl: window.shown }),
        result: () => storageService.saveAiResult(storageService.archiveKey(), 'two', null, photo => ({ ...photo, location: 'From AI' })),
        recognition: () => storageService.saveFaceRecognition({ ...known, originalUrl: window.shown }, null),
        remove: () => storageService.deletePhoto('three'),
      };
      const result = {};
      for (const [name, action] of Object.entries(work)) {
        const untouched = await files();
        const outcome = await action().then(value => name === 'load' ? value.length : 'done', () => 'failed');
        if (name === 'load' && outcome > 0) window.shown = (await storageService.loadPhotos()).find(photo => photo.id === 'two').originalUrl;
        result[name] = [outcome, await files() === untouched ? 'same file' : 'changed file'];
      }
      return result;
    });
    const failed = ['failed', 'same file'];
    expect(await run()).toEqual({ load: failed, upload: failed, edit: failed, result: failed, recognition: failed, remove: failed });

    await page.evaluate(end, [PHOTOS, before]);
    expect(await page.evaluate(name => window.archive.text(name), PHOTOS)).toBe(before);
    expect(await run()).toMatchObject({ load: [3, 'same file'], upload: ['done', 'changed file'], edit: ['done', 'changed file'], result: ['done', 'changed file'], remove: ['done', 'changed file'] });
    expect(await stored(page)).toEqual(['added', 'one', 'two']);
  });

  test(`opening an archive whose photo file is ${kind} shows an error, and trying again works`, async ({ page }) => {
    await seed(page);
    const before = await page.evaluate(name => window.archive.text(name), PHOTOS);
    if (kind === 'locked') await page.addInitScript(name => { window.archive.locked[name] = sessionStorage.getItem('free') ? 0 : Infinity; }, PHOTOS);
    else await page.evaluate(start, PHOTOS);
    await page.reload();
    await expect(failure(page)).toContainText('ancestry_db.json');
    await expect(page.getByText('No photos found.', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
    await expect(failure(page)).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    if (kind === 'locked') expect(await page.evaluate(name => { window.archive.locked[name] = 0; return window.archive.text(name); }, PHOTOS)).toBe(before);
    else await page.evaluate(end, [PHOTOS, before]);
    await failure(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.locator('input[type=file]')).toBeEnabled();
    await expect(failure(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Photos', exact: true }).first().click();
    await expect(page.locator('main img')).toHaveCount(3);
    expect(await stored(page)).toEqual(['one', 'three', 'two']);
  });
}

test('the load error is also in Slovak', async ({ page }) => {
  await seed(page);
  await page.evaluate(async name => {
    await window.archive.write(name, '[{');
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' });
  }, PHOTOS);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Fotografie sa nepodarilo načítať.');
  await expect(page.getByRole('button', { name: 'Skúsiť znova', exact: true })).toBeVisible();
});

test('an upload that cannot read the file says so and works when it is tried again', async ({ page }) => {
  await seed(page);
  await page.reload();
  await expect(page.locator('main img')).toHaveCount(3);
  await page.evaluate(name => window.archive.hide(name), PHOTOS);
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await upload(page);
  await expect(page.getByRole('alert')).toContainText('added.png: Could not save this photo.');
  await expect(page.getByRole('status').filter({ hasText: 'Saved: 0 / 1' })).toBeVisible();
  expect(await page.evaluate(() => window.archive.names())).not.toContain(PHOTOS);
  await page.evaluate(name => window.archive.show(name), PHOTOS);
  await upload(page);
  await page.getByRole('button', { name: 'Show all photos', exact: true }).click(); // an import opens on its own photos
  await expect(page.locator('main img')).toHaveCount(4);
  expect(await stored(page)).toHaveLength(4);
});

test('an edit that cannot be saved says so and stays on the page until it is', async ({ page }) => {
  await seed(page);
  await page.reload();
  await page.getByRole('img', { name: 'Photo two', exact: true }).click();
  const description = page.getByRole('textbox', { name: 'Description', exact: true });
  await page.evaluate(name => { window.archive.locked[name] = Infinity; }, PHOTOS);
  await description.fill('Typed meanwhile');
  await description.blur();
  await expect(page.getByRole('alert').filter({ hasText: 'Changes could not be saved.' })).toBeVisible();
  await expect(description).toHaveValue('Typed meanwhile');
  await page.evaluate(name => { window.archive.locked[name] = 0; }, PHOTOS);
  await description.fill('Typed again');
  await description.blur();
  await expect.poll(async () => (await settled(page, PHOTOS)).find(photo => photo.id === 'two').description).toBe('Typed again');
  await expect(page.getByRole('alert').filter({ hasText: 'Changes could not be saved.' })).toHaveCount(0);
  expect(await stored(page)).toHaveLength(3);
});

test('a file that is only busy for a moment is read a little later', async ({ page }) => {
  await seed(page);
  const result = await page.evaluate(async name => {
    const { storageService } = await import('/services/storageService.ts');
    window.archive.locked[name] = 3;
    await storageService.savePhoto(window.newPhoto('busy'));
    await window.archive.hide(name);
    setTimeout(() => window.archive.show(name), 250);
    await storageService.savePhoto(window.newPhoto('moved'));
    return (await storageService.loadPhotos()).length;
  }, PHOTOS);
  expect(result).toBe(5);
});

test('a second tab does not start a new file while the first one replaces it', async ({ page, context }) => {
  await seed(page);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('main img')).toHaveCount(3);
  await page.evaluate(name => window.archive.hide(name), PHOTOS);
  const saving = other.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    return storageService.savePhoto(window.newPhoto('other')).then(() => 'saved', () => 'failed');
  });
  await page.evaluate(async name => { await new Promise(resolve => setTimeout(resolve, 300)); await window.archive.show(name); }, PHOTOS);
  expect(await saving).toBe('saved');
  expect(await stored(page)).toEqual(['one', 'other', 'three', 'two']);
});

test('a new folder works, also with pictures of its own and with an empty file from an earlier version', async ({ page }) => {
  await connect(page);
  await page.evaluate(async name => {
    const images = await (await window.archive.folder()).getDirectoryHandle('images', { create: true });
    for (const own of ['holiday.jpg', 'document_scan.jpg', 'document_1_original.jpg', 'wedding_original_2.jpg']) await images.getFileHandle(own, { create: true });
    await window.archive.write(name, '');
  }, PHOTOS);
  await page.reload();
  await expect(page.getByText('No photos found.', { exact: true })).toBeVisible();
  await page.evaluate(async name => (await window.archive.folder()).removeEntry(name), PHOTOS);
  await page.reload();
  await expect(page.getByText('No photos found.', { exact: true })).toBeVisible();
  // Opening a folder leaves no file behind that another program could take for the archive.
  expect(await page.evaluate(() => window.archive.names())).toEqual(['images']);
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await upload(page);
  await expect(page.locator('main img')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('main img')).toHaveCount(1);
  expect(await stored(page)).toHaveLength(1);
  // Neither the documents nor renaming a person take those pictures for lost documents.
  expect(await page.evaluate(async ({ first, renamed }) => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.connectFileSystem();
    await storageService.saveFamilyTree(first);
    await storageService.saveFamilyTree(renamed);
    const documents = await storageService.loadDocuments();
    await window.addDocument('letter');
    return [documents.length, (await storageService.loadDocuments()).length];
  }, { first: tree('a'), renamed: { ...tree('a'), people: [{ id: 'a', name: 'Renamed' }] } })).toEqual([0, 1]);
});

test('every image name the app has given counts as a sign of a lost file, and similar ones do not', async ({ page }) => {
  await page.goto('/');
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const result = await page.evaluate(async names => {
    const { PHOTO_ORIGINAL, DOCUMENT_IMAGE } = await import('/services/archiveFolder.ts');
    return names.map(name => [PHOTO_ORIGINAL.test(name), DOCUMENT_IMAGE.test(name)]);
  }, ['k3j9x0a1b_original.jpg', `k3j9x0a1b_original_${id}.webp`, `document_${id}_${id}_original_${id}.png`, `document_${id}_${id}_thumbnail_${id}.webp`,
    `document_${id}_${id}_restored_${id}.jpg`, `document_${id}_restored_${id}.jpg`, `document_${id}_thumbnail_${id}.webp`,
    'document_scan.jpg', `document_${id}.jpg`, 'document_1_original.jpg', 'trip_original_2.jpg', 'original.jpg']);
  const photo = [true, false], document = [false, true], neither = [false, false];
  expect(result).toEqual([photo, photo, document, document, document, document, document, neither, neither, neither, neither, neither]);
});

test('a first photo that could not be stored does not make its folder look damaged', async ({ page }) => {
  await connect(page);
  const outcome = await page.evaluate(async name => {
    const { storageService } = await import('/services/storageService.ts');
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    let writes = 0;
    // The list with the photo in it, after its images.
    FileSystemFileHandle.prototype.createWritable = function (...options) {
      if (this.name === name && ++writes === 2) throw new DOMException('Full', 'QuotaExceededError');
      return createWritable.apply(this, options);
    };
    return storageService.savePhoto(window.newPhoto('first')).then(() => 'saved', error => error.name);
  }, PHOTOS);
  expect(outcome).toBe('QuotaExceededError');
  await page.reload();
  await expect(page.getByText('No photos found.', { exact: true })).toBeVisible();
});

const SUGGESTIONS = 'ancestry_tree_suggestions.json';
const tree = (...people) => ({ rootId: people[0], people: people.map(id => ({ id, name: `Person ${id}` })), families: [] });

test('a tree that was missing when the archive was opened is not replaced once it is back', async ({ page }) => {
  await connect(page);
  await page.evaluate(async value => (await import('/services/storageService.ts')).storageService.saveFamilyTree(value), tree('a', 'b'));
  await page.evaluate(name => window.archive.hide(name), TREE);
  await page.reload();
  await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  await page.getByRole('combobox', { name: 'Your name', exact: true }).fill('Someone');
  await page.evaluate(name => window.archive.show(name), TREE);
  await page.getByRole('button', { name: 'Start my tree', exact: true }).click();
  await expect.soft(page.getByRole('alert')).toContainText('Nothing was saved');
  expect(await page.evaluate(async name => JSON.parse(await window.archive.text(name)).people.length, TREE)).toBe(2);
  await page.reload();
  await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Select Person a', exact: true })).toBeVisible();
});

test('a tree or its suggestions that disappear during the visit are not taken for new ones', async ({ page }) => {
  await connect(page);
  const outcomes = await page.evaluate(async ({ name, first, second }) => {
    const { storageService } = await import('/services/storageService.ts');
    const outcome = work => work.then(() => 'done', () => 'failed');
    await storageService.saveFamilyTree(first);
    await storageService.saveTreeSuggestions({ suggestions: [] });
    await window.archive.hide(name);
    await window.archive.hide('ancestry_tree_suggestions.json');
    return [await outcome(storageService.loadFamilyTree()), await outcome(storageService.saveFamilyTree(second)), await outcome(storageService.loadTreeSuggestions()),
      await outcome(storageService.saveTreeSuggestions({ suggestions: [] })), await window.archive.names()];
  }, { name: TREE, first: tree('a', 'b'), second: tree('a') });
  expect(outcomes).toEqual(['failed', 'failed', 'failed', 'failed', [`${TREE}.away`, 'ancestry_tree_suggestions.json.away', 'images'].sort()]);
});

test('a renamed person is not saved while the photos or documents with the name cannot be read', async ({ page }) => {
  await seed(page);
  const result = await page.evaluate(async ({ photos, documents, treeFile, first }) => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.savePhoto({ ...window.newPhoto('tagged'), people: ['Person a'] });
    await storageService.saveFamilyTree(first);
    const pages = [await storageService.storeDocumentPage('letter', window.newPhoto('x').originalUrl, 'letter.png')];
    await storageService.saveDocument({ id: 'letter', pages, uploadDate: 1, senders: [{ name: 'Person a', personId: 'a' }], recipients: [], date: '', location: '', description: '', notes: '' });
    const renamed = { ...first, people: first.people.map(person => person.id === 'a' ? { ...person, name: 'Renamed' } : person) };
    const rename = () => storageService.saveFamilyTree(renamed).then(() => 'done', () => 'failed');
    const names = async () => [JSON.parse(await window.archive.text(treeFile)).people[0].name, JSON.parse(await window.archive.text(photos)).find(photo => photo.id === 'tagged').people[0], JSON.parse(await window.archive.text(documents))[0].senders[0].name];
    const found = [];
    // A new visit whose documents did not load.
    await storageService.connectFileSystem();
    await storageService.loadPhotos();
    for (const file of [photos, documents]) {
      await window.archive.hide(file);
      found.push(await rename());
      await window.archive.show(file);
      found.push(await names());
    }
    found.push(await rename(), await names());
    return found;
  }, { photos: PHOTOS, documents: DOCUMENTS, treeFile: TREE, first: tree('a', 'b') });
  const old = ['Person a', 'Person a', 'Person a'];
  expect(result).toEqual(['failed', old, 'failed', old, 'done', ['Renamed', 'Renamed', 'Renamed']]);
});

test('a missing documents file is an error when the folder has pages of documents, and not in a new folder', async ({ page }) => {
  await connect(page);
  const result = await page.evaluate(async name => {
    const { storageService } = await import('/services/storageService.ts');
    const add = window.addDocument;
    const outcome = work => work.then(value => value ? value.length : 'done', () => 'failed');
    const found = [await outcome(storageService.loadDocuments()), await outcome(add('first'))];
    await window.archive.hide(name);
    await storageService.connectFileSystem(); // a new visit knows nothing of the file
    found.push(await outcome(storageService.loadDocuments()), await outcome(add('second')), (await window.archive.names()).includes(name));
    await window.archive.show(name);
    found.push(await outcome(add('second')), await outcome(storageService.loadDocuments()));
    return found;
  }, DOCUMENTS);
  expect(result).toEqual([0, 'done', 'failed', 'failed', false, 'done', 2]);
});

for (const name of [PHOTOS, DOCUMENTS, TREE, SUGGESTIONS]) test(`a first save of ${name} that fails leaves nothing behind that locks the archive`, async ({ page }) => {
  await connect(page);
  const result = await page.evaluate(async ({ name, tree }) => {
    const { storageService } = await import('/services/storageService.ts');
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    let fail = false;
    FileSystemFileHandle.prototype.createWritable = function (...options) {
      if (fail && this.name === name) throw new DOMException('Held by another program', 'NoModificationAllowedError');
      return createWritable.apply(this, options);
    };
    const save = () => ({
      'ancestry_db.json': () => storageService.savePhoto(window.newPhoto('one')),
      'ancestry_documents.json': () => window.addDocument('letter'),
      'ancestry_family_tree.json': () => storageService.saveFamilyTree(tree),
      'ancestry_tree_suggestions.json': () => storageService.saveTreeSuggestions({ suggestions: [] }),
    })[name]().then(() => 'saved', error => error.name);
    const visit = async () => {
      if (!await storageService.connectFileSystem()) throw new Error('Could not open the test folder');
      return [(await storageService.loadPhotos()).length, (await storageService.loadDocuments()).length, (await storageService.loadFamilyTree()).people.length, (await storageService.loadTreeSuggestions()).suggestions.length];
    };
    const present = async () => (await window.archive.names()).includes(name);
    const found = [];
    fail = true;
    found.push(await save(), await present(), await visit());
    // Left behind by an earlier version. This one did not create it, so it does not remove it either.
    await window.archive.folder().then(folder => folder.getFileHandle(name, { create: true }));
    found.push(await visit(), await save(), await present());
    fail = false;
    found.push(await visit(), await save(), JSON.parse(await window.archive.text(name)) !== null);
    return found;
  }, { name, tree: tree('a') });
  const none = [0, 0, 0, 0], refused = 'NoModificationAllowedError';
  expect(result).toEqual([refused, false, none, none, refused, true, none, 'saved', true]);
});

test('an emptied tree file is an error when photos refer to people of a tree', async ({ page }) => {
  await connect(page);
  const outcomes = await page.evaluate(async name => {
    const { storageService } = await import('/services/storageService.ts');
    const outcome = () => storageService.loadFamilyTree().then(tree => tree.people.length, () => 'failed');
    await window.archive.write(name, '');
    await storageService.savePhoto(window.newPhoto('one'));
    const found = [await outcome()];
    await storageService.savePhoto({ ...window.newPhoto('two'), people: ['Ann'], personIds: ['a'] });
    return [...found, await outcome()];
  }, TREE);
  expect(outcomes).toEqual([0, 'failed']);
});

test('a folder file is not written while it is being read', async ({ page }) => {
  await seed(page);
  const events = await page.evaluate(async ({ photos, treeFile, tree }) => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveFamilyTree(tree);
    const { getFile, createWritable } = FileSystemFileHandle.prototype;
    const [photo] = await storageService.loadPhotos();
    const run = async (name, read, write) => {
      const order = [];
      FileSystemFileHandle.prototype.getFile = async function () {
        if (this.name !== name || order.length) return getFile.call(this);
        order.push('reading');
        await new Promise(resolve => setTimeout(resolve, 400));
        const file = await getFile.call(this);
        order.push('read');
        return file;
      };
      FileSystemFileHandle.prototype.createWritable = function (...options) {
        if (this.name === name) order.push('writing');
        return createWritable.apply(this, options);
      };
      const reading = read();
      while (!order.length) await new Promise(resolve => setTimeout(resolve, 5));
      await Promise.all([reading, write()]);
      Object.assign(FileSystemFileHandle.prototype, { getFile, createWritable });
      return order;
    };
    return [
      await run(treeFile, () => storageService.loadFamilyTree(), () => storageService.saveFamilyTree(tree)),
      await run(photos, () => storageService.refreshPhoto(photo.id), () => storageService.savePhoto({ ...photo, description: 'Edited' }, photo)),
    ];
  }, { photos: PHOTOS, treeFile: TREE, tree: tree('a') });
  expect(events).toEqual([['reading', 'read', 'writing'], ['reading', 'read', 'writing']]);
});

const renameInTree = async page => {
  await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  if (!await page.getByRole('button', { name: /edit details/i }).isVisible()) await page.getByRole('button', { name: 'Select Person a', exact: true }).click();
};
/** Page images without a list, as an interrupted first import by an earlier version left them. */
const leftoverPages = async page => {
  await seed(page);
  await page.evaluate(async ({ name, first }) => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveFamilyTree(first);
    await window.addDocument('letter');
    await (await window.archive.folder()).removeEntry(name);
  }, { name: DOCUMENTS, first: tree('a') });
};
const imageCount = page => page.evaluate(async () => {
  let count = 0;
  for await (const name of (await (await window.archive.folder()).getDirectoryHandle('images')).keys()) if (name.startsWith('document_')) count++;
  return count;
});
const openDocuments = page => page.getByRole('link', { name: 'Documents', exact: true }).first().click();
const startNew = page => page.getByRole('button', { name: 'Start a new documents list', exact: true });

test('pages without a list: renaming names the cause, and the user can start a new list that keeps the images', async ({ page }) => {
  await leftoverPages(page);
  await page.reload();
  await renameInTree(page);
  await page.getByRole('button', { name: /edit/i }).last().click();
  await page.getByRole('textbox', { name: /first name/i }).first().fill('Renamed');
  await page.getByRole('button', { name: /^save/i }).last().click();
  await expect(page.getByRole('alert')).toContainText('Open the Documents page');
  await openDocuments(page);
  await expect(page.getByRole('alert')).toContainText('ancestry_documents.json');
  const dialogs = [];
  let accept = false;
  page.on('dialog', dialog => { dialogs.push(dialog.message()); return accept ? dialog.accept() : dialog.dismiss(); });
  await startNew(page).click();
  expect(dialogs).toEqual([expect.stringContaining('No image will be deleted.')]);
  expect(await page.evaluate(() => window.archive.names())).not.toContain(DOCUMENTS);
  accept = true;
  await startNew(page).click();
  await expect(page.getByText('No documents found.', { exact: true })).toBeVisible();
  expect(await page.evaluate(name => window.archive.text(name), DOCUMENTS)).toBe('[]');
  expect(await imageCount(page)).toBe(2);
  const renamed = await page.evaluate(async value => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveFamilyTree(value);
    return (await storageService.loadFamilyTree()).people[0].name;
  }, { ...tree('a'), people: [{ id: 'a', name: 'Renamed' }] });
  expect(renamed).toBe('Renamed');
});

test('a documents list that is back is never replaced by a new one', async ({ page }) => {
  await seed(page);
  await page.evaluate(async name => { await window.addDocument('letter'); await window.archive.hide(name); }, DOCUMENTS);
  await page.reload();
  await openDocuments(page);
  await expect(startNew(page)).toBeVisible();
  await page.evaluate(name => window.archive.show(name), DOCUMENTS);
  page.on('dialog', dialog => dialog.accept());
  await startNew(page).click();
  await expect(page.locator('.doc-tile')).toHaveCount(1);
  expect(await page.evaluate(async name => JSON.parse(await window.archive.text(name)).length, DOCUMENTS)).toBe(1);
});

for (const kind of ['locked', 'damaged', 'truncated']) test(`no new documents list is offered while the file is ${kind}`, async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.addDocument('letter'));
  if (kind === 'locked') await page.addInitScript(name => { window.archive.locked[name] = Infinity; }, DOCUMENTS);
  else await page.evaluate(failures[kind].start, DOCUMENTS);
  await page.reload();
  await openDocuments(page);
  await expect(page.getByRole('alert')).toContainText('The documents could not be loaded.');
  await expect(startNew(page)).toHaveCount(0);
  // Also not when it is asked for directly.
  const [before, outcome, after] = await page.evaluate(async name => {
    const { storageService } = await import('/services/storageService.ts');
    const before = await window.archive.text(name);
    return [before, await storageService.replaceLostDocuments().then(() => 'done', () => 'failed'), await window.archive.text(name)];
  }, DOCUMENTS);
  expect([outcome, after]).toEqual(['failed', before]);
});

test('the texts about lost documents are also in Slovak', async ({ page }) => {
  await leftoverPages(page);
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' });
  });
  await page.reload();
  await page.getByRole('link', { name: 'Dokumenty', exact: true }).first().click();
  await expect(page.getByRole('alert')).toContainText('Zoznam dokumentov (ancestry_documents.json) chýba');
  await expect(page.getByRole('button', { name: 'Začať nový zoznam dokumentov', exact: true })).toBeVisible();
});
