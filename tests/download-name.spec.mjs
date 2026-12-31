import { test, expect } from '@playwright/test';
import { archive, openCloudApp, photo as cloudPhoto } from './cloud-app.mjs';
import { loadSource } from './metadata-files.mjs';

const { readFileMetadata } = await loadSource('utils/fileMetadata.ts');

/** Images of the cloud archive come from another origin, where browsers ignore the link's own file name. */
const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/x/o';

async function seed(page, { blocked = false, language = 'en', original, hold, ...fields } = {}) {
  await page.goto('/');
  const [jpeg, png] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 300; canvas.height = 200;
    canvas.getContext('2d').fillRect(0, 0, 300, 200);
    return ['image/jpeg', 'image/png'].map(type => canvas.toDataURL(type).split(',')[1]);
  });
  await page.context().route(`${STORAGE}/**`, async route => {
    const name = new URL(route.request().url()).pathname.split('%2F').pop();
    if (blocked && route.request().resourceType() === 'fetch') return route.abort();
    if (route.request().resourceType() === 'fetch') await hold?.(name);
    return route.fulfill({
      // The stored type is not to be trusted: the bytes are.
      body: name === 'original' && original || Buffer.from(name === 'original' ? jpeg : png, 'base64'), contentType: name === 'original' ? 'application/octet-stream' : 'image/png',
      headers: { 'access-control-allow-origin': '*', 'content-disposition': `inline; filename*=utf-8''${name}` },
    });
  });
  await page.evaluate(async ({ storage, language, fields }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'local' });
    await storageService.savePhoto({
      id: 'cloud-1', fileName: 'scan.jpg', originalUrl: `${storage}/photos%2Fcloud-1%2Foriginal?alt=media`, restoredUrl: `${storage}/photos%2Fcloud-1%2Frestored?alt=media`,
      uploadDate: 1, dateOfPhoto: '1960', description: 'Memory', location: '', tags: [], isRestoring: false, people: [], faceTags: [], ...fields,
    });
  }, { storage: STORAGE, language, fields });
  await page.reload();
  await page.getByRole('img', { name: 'Memory', exact: true }).click();
  return { jpeg, png };
}

const editor = page => page.getByRole('dialog', { name: /^(Photo Details|Detail)/ });
const link = page => editor(page).getByRole('link', { name: /^(Download|Stiahnuť)$/ });
const toggle = page => editor(page).getByRole('button', { name: /^Toggle Original/ });
const message = (page, text = 'Saved without its details.') => editor(page).getByText(text, { exact: true });
const saved = async file => {
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return { name: file.suggestedFilename(), bytes, data: bytes.toString('base64'), said: readFileMetadata(bytes) };
};
/** `click`: without it the button is pressed with the mouse, which leaves a field. */
const download = async (page, click = () => link(page).click()) => saved((await Promise.all([page.waitForEvent('download'), click()]))[0]);
/** The picture without what was added to it. */
const pixels = (page, data) => page.evaluate(async data => {
  const image = await createImageBitmap(await (await fetch(`data:;base64,${data}`)).blob()), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return [image.width, image.height, [...new Uint8Array(await crypto.subtle.digest('SHA-256', context.getImageData(0, 0, image.width, image.height).data))].join()];
}, data);
/** Opens the photo; `replaceScan()` in the page then puts another scan into it, as from another device. */
const openReplaceable = async page => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    // Reading the photo again on opening it brings the scan that somebody else has put in.
    storageService.refreshPhoto = async () => {
      const [photo] = await storageService.loadPhotos();
      await new Promise(resolve => { window.replaceScan = resolve; });
      return { ...photo, originalUrl: photo.originalUrl.replace('original', 'better'), originalRevision: 'v2', fileDetails: { v2: { author: 'Eva Vzorová' } } };
    };
  });
  await page.getByRole('img', { name: 'Memory', exact: true }).click();
  await page.waitForFunction(() => window.replaceScan);
};
const WRITER = '**/utils/writeMetadata.ts*';

test('both versions download with their own details, and with the extension of their real format', async ({ page }) => {
  const { jpeg, png } = await seed(page, { people: ['Ján Vzor'], faceTags: [{ id: 'f', name: 'Ján Vzor', x: 60, y: 50 }], restoredFrame: { x: 20, y: 0, width: 80, height: 100, turns: 0 } });
  const enhanced = await download(page);
  expect(enhanced.name).toBe('family-time-box-cloud-1.png');
  expect(await pixels(page, enhanced.data)).toEqual(await pixels(page, png));
  expect(enhanced.said).toMatchObject({ title: 'Memory', comment: 'Memory\nDate: 1960', keywords: ['Person: Ján Vzor', 'Family Time Box photo: cloud-1'] });
  expect(enhanced.bytes.toString('utf8')).toContain('compositeWithTrainedAlgorithmicMedia');
  await toggle(page).click();
  const original = await download(page), areaOf = ({ bytes }) => bytes.toString('utf8').match(/stArea:x="([^"]*)"/)[1];
  expect(original.name).toBe('family-time-box-cloud-1.jpg');
  expect(await pixels(page, original.data)).toEqual(await pixels(page, jpeg));
  expect(original.said).toMatchObject({ title: 'Memory', comment: 'Memory\nDate: 1960' });
  expect(original.bytes.toString('utf8')).not.toContain('compositeWithTrainedAlgorithmicMedia');
  expect(Number(areaOf(original))).toBeCloseTo(0.6, 2);
  expect(Number(areaOf(enhanced))).not.toBeCloseTo(0.6, 2);
  await expect(message(page)).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
});

test('when the image cannot be read, it opens beside the app', async ({ page }) => {
  await seed(page, { blocked: true });
  const [opened] = await Promise.all([page.waitForEvent('popup'), link(page).click()]);
  expect(opened.url()).toContain('restored');
  await expect(editor(page)).toBeVisible();
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  await expect(message(page)).toHaveCount(0);
});

test('a text that is still being typed is in the download', async ({ page }) => {
  await seed(page, { fileDetails: { 'cloud-1-legacy-v1': { fileName: 'scan.tif' } } });
  const pressed = () => link(page).evaluate(element => element.click()); // the field keeps the focus
  const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
  await description.fill('Typed just now');
  const first = await download(page, pressed);
  await expect(description).toBeFocused();
  expect(first.said.title).toBe('Typed just now');
  await editor(page).getByRole('button', { name: 'File details', exact: true }).click();
  const back = editor(page).getByRole('textbox', { name: 'Text on the back', exact: true });
  await back.fill('Pre Evu');
  const second = await download(page, pressed);
  await expect(back).toBeFocused();
  expect(second.said.comment).toContain('On the back: Pre Evu');
  // It is stored as well, before anything else could have saved it.
  await expect.poll(() => page.evaluate(async () => {
    const [{ description, fileDetails }] = await (await import('/services/storageService.ts')).storageService.loadPhotos();
    return [description, ...Object.values(fileDetails).map(({ back }) => back)];
  })).toEqual(['Typed just now', 'Pre Evu']);
  await expect(back).toBeFocused();
  await page.reload();
  await page.getByRole('img', { name: 'Typed just now', exact: true }).first().click();
  await expect(description).toHaveValue('Typed just now');
});

test('a format that takes no details is saved as it is, and the app says so', async ({ page }) => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  await seed(page, { language: 'sk', original: gif, restoredUrl: undefined });
  const announced = editor(page).locator('[aria-live="polite"]').filter({ has: page.getByText('Uložené bez údajov.', { exact: true }) });
  expect(await download(page)).toMatchObject({ name: 'family-time-box-cloud-1.gif', data: gif.toString('base64') });
  await expect(announced).toBeVisible();
  // On a phone nothing sticks out or hides the button.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(message(page, 'Uložené bez údajov.')).toBeInViewport({ ratio: 1 });
  await expect(link(page)).toBeInViewport({ ratio: 1 });
  expect(await message(page, 'Uložené bez údajov.').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

for (const [name, answer] of Object.entries({
  'cannot be loaded': route => route.abort(),
  fails: route => route.fulfill({ contentType: 'text/javascript', body: 'export const writeMetadata = () => { throw new Error("broken"); };' }),
})) test(`when the writer ${name}, the picture is saved as it is`, async ({ page }) => {
  await page.route(WRITER, answer);
  const { png } = await seed(page);
  expect(await download(page)).toMatchObject({ name: 'family-time-box-cloud-1.png', data: png });
  await expect(message(page)).toBeVisible();
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  // The message was about that version.
  await toggle(page).click();
  await expect(message(page)).toHaveCount(0);
});

test('a writer that never arrives holds up the picture for ten seconds', async ({ page }) => {
  await page.route(WRITER, () => {});
  const files = [];
  page.on('download', file => files.push(file));
  const { png } = await seed(page);
  await page.clock.install({ time: new Date('2026-01-01T10:00:00') });
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00'));
  const [response] = await Promise.all([page.waitForResponse(response => response.request().resourceType() === 'fetch' && response.url().includes('restored')), link(page).click()]);
  await response.finished();
  await page.waitForTimeout(500); // the page reads it
  await page.clock.runFor(9900);
  await page.waitForTimeout(300);
  expect(files).toHaveLength(0);
  await page.clock.runFor(200);
  await expect.poll(() => files.length).toBe(1);
  expect((await saved(files[0])).data).toBe(png);
  await expect(message(page)).toBeVisible();
});

test('a download that ends without details after a switch is not reported under the other version', async ({ page }) => {
  let arrive;
  const waiting = new Promise(resolve => { arrive = resolve; });
  await page.route(WRITER, route => route.abort());
  await seed(page, { hold: () => waiting });
  await link(page).click();
  await toggle(page).click();
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  const [file] = await Promise.all([page.waitForEvent('download'), arrive()]);
  expect(file.suggestedFilename()).toBe('family-time-box-cloud-1.png');
  await page.waitForTimeout(300);
  await expect(message(page)).toHaveCount(0);
  await toggle(page).click();
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  await expect(message(page)).toBeVisible();
});

test('a scan replaced just before the click, but not on screen yet, does not lend its details to the old picture', async ({ page }) => {
  const { jpeg, png } = await seed(page, { restoredUrl: undefined, fileDetails: { 'cloud-1-legacy-v1': { author: 'Ján Vzor' } } });
  await openReplaceable(page);
  const shown = () => link(page).getAttribute('href');
  const old = await download(page, () => link(page).evaluate(async element => {
    window.replaceScan();
    for (let step = 0; step < 100; step++) await null; // the app has the new photo; React draws it in a later task
    window.hrefAtClick = element.href;
    element.click();
  }));
  expect(await page.evaluate(() => window.hrefAtClick)).toContain('original');
  expect([old.name, old.said.author]).toEqual(['family-time-box-cloud-1.jpg', 'Ján Vzor']);
  expect(await pixels(page, old.data)).toEqual(await pixels(page, jpeg));
  await expect.poll(shown).toContain('better');
  const next = await download(page);
  expect([next.name, next.said.author]).toEqual(['family-time-box-cloud-1.png', 'Eva Vzorová']);
  expect(await pixels(page, next.data)).toEqual(await pixels(page, png));
});

test('a scan replaced while its download runs is saved with its own details', async ({ page }) => {
  let arrive;
  const waiting = new Promise(resolve => { arrive = resolve; });
  await seed(page, { restoredUrl: undefined, fileDetails: { 'cloud-1-legacy-v1': { author: 'Ján Vzor' } }, hold: name => name === 'original' ? waiting : undefined });
  await openReplaceable(page);
  await link(page).click();
  await page.evaluate(() => window.replaceScan());
  await expect(link(page)).toHaveAttribute('href', /better/);
  const [file] = await Promise.all([page.waitForEvent('download'), arrive()]);
  const old = await saved(file);
  expect([old.name, old.said.author]).toEqual(['family-time-box-cloud-1.jpg', 'Ján Vzor']);
});

test('a second click waits for the first download; what is saved is what was shown at the click', async ({ page }) => {
  const waiting = {}, arrive = {};
  for (const name of ['original', 'restored']) waiting[name] = new Promise(resolve => { arrive[name] = resolve; });
  const asked = [], files = [];
  await seed(page, { hold: name => { asked.push(name); return waiting[name]; } });
  page.on('download', file => files.push(file));
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  await link(page).click();
  await expect(link(page)).toHaveAttribute('aria-busy', 'true');
  await link(page).click();
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Later');
  // The other version is another download.
  await toggle(page).click();
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  await link(page).click();
  await expect(link(page)).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => asked).toEqual(['restored', 'original']);
  arrive.restored();
  await expect.poll(() => files.length).toBe(1);
  await expect(link(page)).toHaveAttribute('aria-busy', 'true');
  arrive.original();
  await expect.poll(() => files.length).toBe(2);
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  const [first, second] = await Promise.all(files.map(saved));
  expect([first.name, first.said.title]).toEqual(['family-time-box-cloud-1.png', 'Memory']);
  expect(first.bytes.toString('utf8')).toContain('compositeWithTrainedAlgorithmicMedia');
  expect([second.name, second.said.title]).toEqual(['family-time-box-cloud-1.jpg', 'Later']);
  expect(second.bytes.toString('utf8')).not.toContain('compositeWithTrainedAlgorithmicMedia');
});

for (const unavailable of [false, true]) test(`an editor whose file details ${unavailable ? 'could not be loaded gets the rest, and is told' : 'are there is told nothing'}`, async ({ page }) => {
  const { notes: _apart, ...one } = cloudPhoto('one', { description: 'Garden' });
  const { server } = await openCloudApp(page, { role: 'editor', data: archive({ photos: { one }, photoFiles: { one: { scans: { 'one-legacy-v1': { author: 'Eva Vzorová' } } } } }) });
  if (unavailable) {
    server.deniedLists.push('photoFiles');
    await page.reload();
  }
  await page.goto('/?photo=one&edit');
  await expect(link(page)).toBeVisible();
  const file = await download(page);
  expect([file.said.title, file.said.author]).toEqual(['Garden', unavailable ? undefined : 'Eva Vzorová']);
  await expect(link(page)).toHaveAttribute('aria-busy', 'false');
  await expect(message(page)).toHaveCount(unavailable ? 1 : 0);
});

test('the labels are in the language of the app at the click, also when it is changed while the editor is open', async ({ page }) => {
  await seed(page, { location: 'Vzorov', dateOfPhoto: '1989-07-15' });
  const english = await download(page);
  expect(english.said).toMatchObject({ comment: 'Memory\nDate: July 15, 1989', keywords: ['Place: Vzorov', 'Family Time Box photo: cloud-1'] });
  // The settings are behind the editor, so not with the mouse.
  await page.getByRole('button', { name: 'Settings', exact: true, includeHidden: true }).evaluate(element => element.click());
  await page.getByRole('button', { name: 'Slovenský', exact: true, includeHidden: true }).evaluate(element => element.click());
  await expect(link(page)).toHaveAttribute('title', 'Stiahnuť');
  const slovak = await download(page, () => link(page).evaluate(element => element.click()));
  expect(slovak.said).toMatchObject({ comment: 'Memory\nDátum: 15. júla 1989', keywords: ['Miesto: Vzorov', 'Family Time Box foto: cloud-1'] });
});
