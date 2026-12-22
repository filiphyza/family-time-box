import { gzipSync } from 'node:zlib';
import { expect, mockSignInLibrary, openEditor, openLocalArchive, PAUSED, test } from './built-site.mjs';

// All scripts of a first visit, compressed. Raise it knowingly: every visitor pays for it.
const FIRST_DOWNLOAD_LIMIT = 420_000; // 388,000 when this was written
const AI_HOSTS = { gemini: 'generativelanguage.googleapis.com', claude: 'api.anthropic.com', fal: 'queue.fal.run' }; // each only in its SDK

/** The scripts the page has loaded: name, compressed size, and which AI SDK is inside. */
const watchScripts = page => {
  const scripts = [];
  page.on('response', response => {
    if (/\/assets\/[^/]+\.js$/.test(response.url()) && response.ok()) scripts.push(response.body().then(body => ({
      name: response.url().split('/').pop(), size: gzipSync(body).length,
      sdks: Object.keys(AI_HOSTS).filter(name => body.includes(AI_HOSTS[name])),
    })));
  });
  return () => Promise.all(scripts);
};
const VIEWS = /^(FamilyTree|DocumentsView)-/;
const missing = route => route.fulfill({ status: 404, contentType: 'text/html', body: 'Not found' });
const TREE = '**/assets/FamilyTree-*.js';
const openTree = page => page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
const treeStart = page => page.getByRole('combobox', { name: 'Your name', exact: true });
/** Only the script with the Gemini SDK is missing; its name says nothing about its content. */
const withoutGemini = async page => {
  const state = { missing: true };
  await page.route('**/assets/*.js', async route => {
    const response = await route.fetch();
    return state.missing && (await response.text()).includes(AI_HOSTS.gemini) ? missing(route) : route.fulfill({ response });
  });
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
  const loaded = await scripts();
  expect(loaded).toHaveLength(1);
  expect(loaded[0].sdks).toEqual([]);
  expect(loaded[0].size).toBeLessThan(FIRST_DOWNLOAD_LIMIT);
});

test('the gallery fetches the other pages ahead, and an AI SDK only when it is used', async ({ page, outside }) => {
  await outside.mock('https://generativelanguage.googleapis.com/**', () => ({ json: { candidates: [{ content: { parts: [
    { text: JSON.stringify({ description: 'Seen by Gemini.', location: '', people_count: 0 }) }] } }] } }));
  const scripts = watchScripts(page);
  await openLocalArchive(page, { ...PAUSED, 'ancestry-lens-gemini-key': 'k' });
  await expect.poll(async () => (await scripts()).filter(script => VIEWS.test(script.name)).length).toBe(2);
  expect((await scripts()).flatMap(script => script.sdks)).toEqual([]);

  const editor = await openEditor(page);
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Seen by Gemini.');
  expect((await scripts()).flatMap(script => script.sdks)).toEqual(['gemini']);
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
  await page.getByRole('button', { name: 'Photos', exact: true }).first().click();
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
  await page.getByRole('button', { name: 'Rodokmeň', exact: true }).first().click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Túto časť aplikácie sa nepodarilo načítať.');
  await page.waitForTimeout(1000);
  expect(loads).toBe(0);
  await page.unroute(TREE);
  await alert.getByRole('button', { name: 'Načítať aplikáciu odznova', exact: true }).click();
  await expect.poll(() => loads).toBe(1);
  await page.getByRole('button', { name: 'Rodokmeň', exact: true }).first().click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('combobox')).toBeVisible();
});

test('an error inside a page does not take down the app', async ({ page }) => {
  await page.route(TREE, route => route.fulfill({ contentType: 'text/javascript', body: 'export const FamilyTree = () => { throw new Error("broken view"); };' }));
  await openLocalArchive(page, PAUSED);
  await openTree(page);
  await expect(page.getByRole('alert')).toContainText('This part of the app could not be loaded.');
  await page.getByRole('button', { name: 'Photos', exact: true }).first().click();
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
  await page.getByRole('img', { name: 'Saved before the reload.', exact: true }).click();

  // An edit that could not be saved exists only on the page.
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  editor = page.getByRole('dialog', { name: 'Photo Details', exact: true });
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Not saved.');
  await expect(editor.getByRole('alert')).toBeVisible();
  await editor.getByRole('button', { name: 'Describe with AI', exact: true }).click();
  await expect.poll(() => dialogs.length).toBe(3);
  expect(dialogs[2]).toContain('Reload anyway and lose them?');
  await expect(editor.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Not saved.');
});

test('a TIFF whose decoder is missing is not called damaged', async ({ page }) => {
  await openLocalArchive(page, PAUSED);
  await page.route('**/assets/UTIF-*.js', missing);
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'scan.tif', mimeType: 'image/tiff', buffer: Buffer.from('49492a000800000000000000', 'hex') });
  await expect(page.getByRole('alert')).toContainText('scan.tif: This part of the app could not be loaded.');
});
