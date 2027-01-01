import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { drawing, expect, mockSignInLibrary, openEditor, openLocalArchive, PAUSED, test } from './built-site.mjs';

// All scripts of a first visit, compressed. Raise it knowingly: every visitor pays for it.
const FIRST_DOWNLOAD_LIMIT = 425_000; // 388,000 when this was written, 420,000 on 2027-01-01; builds of the same code differ by about 1,000
const AI_HOSTS = { gemini: 'generativelanguage.googleapis.com', claude: 'api.anthropic.com', fal: 'queue.fal.run' }; // each only in its SDK

// Read from the build that is being served: asking the browser for a script's text can fail when a test reloads or closes the page meanwhile.
const ASSETS = new URL('../dist-csp/assets/', import.meta.url);
const readScript = name => readFileSync(new URL(name, ASSETS));

/** The scripts the page has loaded: name, compressed size, and which AI SDK is inside. */
const watchScripts = page => {
  const names = [];
  page.on('response', response => {
    if (/\/assets\/[^/]+\.js$/.test(response.url()) && response.ok()) names.push(response.url().split('/').pop());
  });
  return () => names.map(name => {
    const body = readScript(name);
    return { name, size: gzipSync(body).length, sdks: Object.keys(AI_HOSTS).filter(sdk => body.includes(AI_HOSTS[sdk])) };
  });
};
const VIEWS = /^(FamilyTree|DocumentsView|PhotoEditor)-/;
const missing = route => route.fulfill({ status: 404, contentType: 'text/html', body: 'Not found' });
const TIFF = Buffer.from('49492a000800000000000000', 'hex'); // its header is enough to ask for the decoder
const TREE = '**/assets/FamilyTree-*.js';
const openTree = page => page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
const treeStart = page => page.getByRole('combobox', { name: 'Your name', exact: true });
/** Only the script with the Gemini SDK is missing; its name says nothing about its content. */
const withoutGemini = async page => {
  const state = { missing: true };
  const names = readdirSync(ASSETS).filter(name => name.endsWith('.js') && readScript(name).includes(AI_HOSTS.gemini));
  expect(names).toHaveLength(1);
  await page.route(`**/assets/${names[0]}`, route => state.missing ? missing(route) : route.continue());
  return state;
};
/** Answers the page's dialogs in turn and keeps their texts. */
const answerDialogs = (page, ...answers) => {
  const texts = [];
  page.on('dialog', dialog => { texts.push(dialog.message()); return answers[texts.length - 1] ? dialog.accept() : dialog.dismiss(); });
  return texts;
};

test('the sign-in page loads one small script, without the AI SDKs and the other pages', async ({ page, outside }) => {
  await mockSignInLibrary(outside);
  const scripts = watchScripts(page);
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
  await page.waitForTimeout(3000); // longer than the gallery waits before it fetches the other pages
  const loaded = scripts();
  expect(loaded).toHaveLength(1);
  expect(loaded[0].sdks).toEqual([]);
  expect(loaded[0].size).toBeLessThan(FIRST_DOWNLOAD_LIMIT);
});

test('the gallery fetches the other pages ahead, and an AI SDK only when it is used', async ({ page, outside }) => {
  await outside.mock('https://generativelanguage.googleapis.com/**', () => ({ json: { candidates: [{ content: { parts: [
    { text: JSON.stringify({ description: 'Seen by Gemini.', location: '', people_count: 0 }) }] } }] } }));
  const scripts = watchScripts(page);
  await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' });
  await expect.poll(() => scripts().filter(script => VIEWS.test(script.name)).length).toBe(3);
  expect(scripts().flatMap(script => script.sdks)).toEqual([]);

  const editor = await openEditor(page);
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Seen by Gemini.');
  expect(scripts().flatMap(script => script.sdks)).toEqual(['gemini']);
});

test('what writes the details into a download is fetched at the click; without it the picture is saved as it is', async ({ page }) => {
  const scripts = watchScripts(page), writers = () => scripts().filter(({ name }) => readScript(name).includes('ImportedKeywords'));
  await openLocalArchive(page, PAUSED);
  const editor = await openEditor(page), link = editor.getByRole('link', { name: 'Download', exact: true });
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('House by the lake');
  const download = async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
    return readFileSync(await file.path());
  };
  await page.waitForTimeout(3000); // longer than the gallery waits before it fetches the other pages
  expect(writers()).toEqual([]);
  const names = readdirSync(ASSETS).filter(name => name.endsWith('.js') && readScript(name).includes('ImportedKeywords'));
  expect(names).toHaveLength(1);
  await page.route(`**/assets/${names[0]}`, missing);
  const plain = await download();
  await expect(editor.getByText('Saved without its details.', { exact: true })).toBeVisible();
  expect(plain.includes('House by the lake')).toBe(false);
  await page.unroute(`**/assets/${names[0]}`);
  expect((await download()).includes('House by the lake')).toBe(true);
  await expect(editor.getByText('Saved without its details.', { exact: true })).toHaveCount(0);
  expect(writers()).toHaveLength(1);
});

test('a page whose script is missing says so, leaves the rest working and can be tried again', async ({ page }) => {
  let requests = 0, answer = route => route.abort('internetdisconnected');
  await page.route(TREE, route => { requests++; return answer(route); });
  await openLocalArchive(page, PAUSED);
  await expect.poll(() => requests).toBeGreaterThan(0); // fetching ahead fails silently
  await expect(page.getByRole('alert')).toHaveCount(0);

  await openTree(page);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('This part of the app could not be loaded.');
  await page.getByRole('link', { name: 'Photos', exact: true }).first().click();
  await expect(page.getByRole('img', { name: 'Family Photo', exact: true })).toBeVisible();
  await openTree(page);

  // Still failing: the message stays. Back online: the page opens.
  const before = requests;
  await alert.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => requests).toBeGreaterThan(before);
  await expect(alert).toBeVisible();
  answer = route => route.continue();
  await alert.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(treeStart(page)).toBeVisible();
  await expect(alert).toHaveCount(0);
  // The pressed button is gone; the keyboard goes on from the start of the page that opened.
  await expect(page.locator('main p', { hasText: /^Family tree$/ })).toBeFocused();
});

test('after a deploy removed the script, Reload opens the new version; nothing reloads by itself', async ({ page }) => {
  await page.route(TREE, missing);
  await openLocalArchive(page, PAUSED);
  await page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ancestry-lens-settings'));
    localStorage.setItem('ancestry-lens-settings', JSON.stringify({ ...settings, language: 'sk' }));
  });
  await page.reload();
  let loads = 0;
  page.on('load', () => { loads++; });
  await page.getByRole('link', { name: 'Rodokmeň', exact: true }).first().click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Túto časť aplikácie sa nepodarilo načítať.');
  await page.waitForTimeout(1000);
  expect(loads).toBe(0);
  await page.unroute(TREE);
  await alert.getByRole('button', { name: 'Načítať aplikáciu odznova', exact: true }).click();
  await expect.poll(() => loads).toBe(1);
  await page.getByRole('link', { name: 'Rodokmeň', exact: true }).first().click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('combobox')).toBeVisible();
});

test('an error inside a page does not take down the app', async ({ page }) => {
  await page.route(TREE, route => route.fulfill({ contentType: 'text/javascript', body: 'export const FamilyTree = () => { throw new Error("broken view"); };' }));
  await openLocalArchive(page, PAUSED);
  await openTree(page);
  await expect(page.getByRole('alert')).toContainText('This part of the app could not be loaded.');
  await page.getByRole('link', { name: 'Photos', exact: true }).first().click();
  await expect(page.getByRole('img', { name: 'Family Photo', exact: true })).toBeVisible();
});

test('a missing AI SDK offers a reload and keeps what was typed', async ({ page, outside }) => {
  await outside.mock('https://generativelanguage.googleapis.com/**', () => ({ status: 429, json: { error: { code: 429, message: 'Quota', status: 'RESOURCE_EXHAUSTED' } } }));
  await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' });
  const gemini = await withoutGemini(page);
  const dialogs = answerDialogs(page, false, false);
  const editor = await openEditor(page);
  const description = editor.getByRole('textbox', { name: 'Description', exact: true });
  const describe = editor.getByRole('button', { name: 'Describe with AI', exact: true });
  await description.fill('Typed by the family.');
  await describe.click();
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toContain('Reload the app now?');
  await expect(description).toHaveValue('Typed by the family.');

  // Back online the same button works; this request then fails for its own reason.
  gemini.missing = false;
  await describe.click();
  await expect.poll(() => dialogs.length).toBe(2);
  expect(dialogs[1]).toContain('Gemini quota exceeded');
});

test('a reload lets a save finish, and asks before it would lose an edit', async ({ page }) => {
  await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' });
  await withoutGemini(page);
  const dialogs = answerDialogs(page, true, true, false);
  let editor = await openEditor(page);
  const reloaded = page.waitForEvent('load');
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Saved before the reload.');
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await reloaded;
  expect(dialogs).toHaveLength(1);
  await expect(page.getByRole('dialog', { name: 'Photo Details', exact: true })).toBeVisible(); // the address brings the photo back

  // An edit that could not be saved exists only on the page.
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  editor = page.getByRole('dialog', { name: 'Photo Details', exact: true });
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Not saved.'); await editor.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await expect(editor.getByRole('alert')).toBeVisible();
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect.poll(() => dialogs.length).toBe(3);
  expect(dialogs[2]).toContain('Not everything is saved yet');
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Not saved.');
});

test('a reload no longer asks about failed edits that loading the archive again has replaced', async ({ page }) => {
  await openLocalArchive(page, PAUSED);
  await page.route(TREE, missing);
  const dialogs = answerDialogs(page);
  const loadAgain = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
  };
  const reloadsAtOnce = async () => {
    await openTree(page);
    const reloaded = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Reload the app', exact: true }).click();
    await reloaded;
    expect(dialogs).toEqual([]);
  };
  const photo = await openEditor(page);
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  await photo.getByRole('textbox', { name: 'Description', exact: true }).fill('Not saved.'); await photo.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await expect(photo.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await loadAgain();
  await expect(page.getByRole('img', { name: 'Family Photo', exact: true })).toBeVisible();
  await reloadsAtOnce();

  // A document whose save fails only after the archive has started to load again.
  if (test.info().project.name === 'webkit') return; // cannot store documents
  const document = await addDocument(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...value) {
      const request = put.apply(this, value);
      window.saving = true;
      const hold = () => { if (window.fail) this.transaction.abort(); else this.count().onsuccess = hold; };
      hold();
      return request;
    };
  });
  await document.getByRole('textbox', { name: 'Description', exact: true }).fill('Not saved.'); await document.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await page.waitForFunction(() => window.saving);
  await page.keyboard.press('Escape');
  await loadAgain();
  await page.evaluate(() => { window.fail = true; });
  await expect(page.locator('main .rk-tile img')).toBeVisible();
  await reloadsAtOnce();
});

test('a TIFF whose decoder is missing is not called damaged', async ({ page }) => {
  await openLocalArchive(page, PAUSED);
  await page.route('**/assets/UTIF-*.js', missing);
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'scan.tif', mimeType: 'image/tiff', buffer: TIFF });
  await expect(page.getByRole('alert')).toContainText('scan.tif: This part of the app could not be loaded.');

  // The same file as the new original of a photo.
  await page.getByRole('link', { name: 'Photos', exact: true }).first().click();
  const editor = await openEditor(page);
  answerDialogs(page, true);
  await editor.locator('input[type=file]').setInputFiles({ name: 'scan.tif', mimeType: 'image/tiff', buffer: TIFF });
  await expect(editor.getByRole('alert')).toContainText('This part of the app could not be loaded.');
});

const LOSE = 'Not everything is saved yet';
/** With the tree's script missing: opens the tree, presses Reload and refuses to lose anything. */
const reloadAsks = async (page, dialogs) => {
  const before = dialogs.length;
  await openTree(page);
  await page.getByRole('button', { name: 'Reload the app', exact: true }).click();
  await expect.poll(() => dialogs.length).toBe(before + 1);
  expect(dialogs.at(-1)).toContain(LOSE);
};
const addDocument = async page => {
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.getByRole('button', { name: 'Add document', exact: true }).first().click();
  await page.locator('input[type=file]').setInputFiles({ name: 'letter.png', mimeType: 'image/png', buffer: await drawing(page) });
  const editor = page.getByRole('dialog', { name: 'Document details', exact: true });
  await expect(editor.getByRole('list', { name: 'Pages' }).getByRole('listitem')).toHaveCount(1);
  return editor;
};

for (const kind of ['photo', 'document']) for (const action of ['describe', 'restore']) {
  test(`a reload asks before it drops a running AI request (${action} a ${kind})`, async ({ page, outside }) => {
    // Playwright's WebKit pages are private windows, where WebKit cannot store the page files in IndexedDB.
    test.skip(kind === 'document' && test.info().project.name === 'webkit');
    const image = (await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' })).toString('base64');
    let finish;
    const answered = new Promise(resolve => { finish = resolve; });
    await outside.mock('https://generativelanguage.googleapis.com/**', async () => {
      await answered;
      return { json: { candidates: [{ content: { parts: [action === 'restore' ? { inlineData: { mimeType: 'image/png', data: image } }
        : { text: JSON.stringify({ description: 'Paid for.', location: '', people_count: 0 }) }] } }] } };
    });
    await page.route(TREE, missing);
    const dialogs = answerDialogs(page);
    const editor = kind === 'photo' ? await openEditor(page) : await addDocument(page);
    await editor.getByRole('button', { name: action === 'describe' ? 'Describe with AI' : kind === 'photo' ? 'Restore' : 'Restore page', exact: true }).click();
    await expect.poll(() => outside.requests.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    // Impatient clicks ask once, not once each.
    await openTree(page);
    const reload = page.getByRole('button', { name: 'Reload the app', exact: true });
    for (let click = 0; click < 3; click++) await reload.click();
    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain(LOSE);
    await page.waitForTimeout(2500);
    expect(dialogs).toHaveLength(1);

    // The page is still there, and the result arrives.
    finish();
    await page.getByRole('link', { name: kind === 'photo' ? 'Photos' : 'Documents', exact: true }).first().click();
    const item = page.locator('main .rk-tile');
    if (action === 'describe') await expect(item.getByRole('img', { name: 'Paid for.' })).toBeVisible();
    else {
      await item.first().click();
      await expect(editor.getByRole('button', { name: kind === 'photo' ? 'Re-Restore' : 'Restore page again', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    // Everything is stored: nothing left to ask about.
    await openTree(page);
    const reloaded = page.waitForEvent('load');
    await reload.click();
    await reloaded;
    expect(dialogs).toHaveLength(1);
  });
}

test('a reload asks while a restored page is being stored, and after an edit of a document failed to save', async ({ page, outside }) => {
  test.skip(test.info().project.name === 'webkit'); // cannot store documents, see above
  const image = (await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' })).toString('base64');
  await outside.mock('https://generativelanguage.googleapis.com/**', () => ({ json: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: image } }] } }] } }));
  await page.route(TREE, missing);
  const dialogs = answerDialogs(page);
  const editor = await addDocument(page);
  // Storing the files hangs until it is released.
  await page.evaluate(() => {
    window.storing = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...value) {
      const request = put.apply(this, value);
      window.storing++;
      // Keeps the transaction open, so it does not complete.
      const hold = () => { if (!window.released) this.count().onsuccess = hold; };
      hold();
      return request;
    };
  });
  await editor.getByRole('button', { name: 'Restore page', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.storing)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await reloadAsks(page, dialogs);
  await page.evaluate(() => { window.released = true; });

  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.locator('main .rk-tile').first().click();
  await expect(editor.getByRole('button', { name: 'Restore page again', exact: true })).toBeVisible();
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Not saved.'); await editor.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await expect(editor.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await reloadAsks(page, dialogs);
});

test('a reload asks before it loses text that was typed but not saved yet', async ({ page }) => {
  await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' });
  await withoutGemini(page);
  const answers = [];
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); return answers.shift() ? dialog.accept() : dialog.dismiss(); });
  const check = async editor => {
    const before = dialogs.length;
    answers.push(true, false); // yes, reload; no, do not lose it
    await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
    await expect.poll(() => dialogs.length).toBe(before + 2);
    expect(dialogs.at(-1)).toContain(LOSE);
  };
  const editors = [await openEditor(page)];
  if (test.info().project.name !== 'webkit') editors.push('document');
  for (let editor of editors) {
    if (editor === 'document') { await page.keyboard.press('Escape'); editor = await addDocument(page); }
    await editor.getByRole('button', { name: 'Restoration instructions', exact: true }).click();
    const notes = editor.getByRole('textbox', { name: 'Notes for the AI (optional)', exact: true });
    await notes.fill('The coat was navy');
    await check(editor);
    await expect(notes).toHaveValue('The coat was navy');
    await notes.fill('');
    const person = editor.getByRole('combobox', { name: /^(Person name|Authors)$/ }).first();
    await person.fill('Anna');
    await check(editor);
    await person.fill('');
    await person.press('Escape');
    // 31 February stays in the field and is not saved.
    await editor.getByRole('combobox', { name: /precision/i }).selectOption('date');
    await editor.getByRole('spinbutton', { name: /year/ }).fill('1950');
    await editor.getByRole('combobox', { name: /month/ }).selectOption('2');
    await editor.getByRole('spinbutton', { name: /day/ }).fill('31');
    await check(editor);
  }
});

test('when the photo editor is missing, that can be seen and closed, and trying again opens it', async ({ page }) => {
  let gone = true;
  await page.route('**/assets/PhotoEditor-*.js', route => gone ? missing(route) : route.continue());
  await openLocalArchive(page, PAUSED);
  await page.locator('.rk-gallery img').first().click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('This part of the app could not be loaded.');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await alert.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await page.locator('.rk-gallery img').first().click();
  gone = false;
  await alert.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toBeVisible();
});

test('when the series dialog is missing, that can be closed, and trying again opens it', async ({ page }) => {
  const state = { missing: true };
  await page.route('**/assets/SeriesDialogs-*.js', route => state.missing ? missing(route) : route.continue());
  await openLocalArchive(page, PAUSED);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('checkbox', { name: /Group photo series/ }).check();
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.locator('main .rk-tile').first().click();
  const add = page.getByRole('button', { name: 'Add to series', exact: true });
  await add.click();
  await page.getByRole('alert').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await add.click();
  state.missing = false;
  await page.getByRole('alert').getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add to series', exact: true })).toBeVisible();
});
