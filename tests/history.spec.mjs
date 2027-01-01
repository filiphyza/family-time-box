import { test, expect } from '@playwright/test';
import { addressOf, archive, letter, openCloudApp, photo } from './cloud-app.mjs';

const DAY = 24 * 3600_000, START = Date.UTC(2026, 10, 1, 12);
const entry = (at, extra) => ({ kind: 'photo', targetId: 'one', label: 'Garden', targets: [`${extra.kind || 'photo'}:${extra.targetId || 'one'}`], action: 'changed', at: START + at * DAY, by: addressOf('eva'), byPersonId: 'cousin', via: 'app', changes: [], record: {}, ...extra });
const change = (field, before, after) => ({ field, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) });
const HISTORY = {
  h1: entry(1, { action: 'start', by: null, byPersonId: undefined, via: 'script', record: { description: 'Garden', dateOfPhoto: '1950' } }),
  h2: entry(2, { changes: [change('dateOfPhoto', '1950', '1953')] }),
  h3: entry(3, { via: 'claude', by: addressOf('jan'), byPersonId: undefined, changes: [change('location', undefined, 'Nitra')] }),
  h4: entry(4, { via: 'server', by: null, byPersonId: undefined, changes: [change('people', [], ['Uncle Novák']), change('somethingNew', 1, 2)] }),
  h5: entry(5, { kind: 'suggestion', targetId: 's1', label: '1953-05', targets: ['suggestion:s1', 'photo:one'], by: addressOf('anna'), byPersonId: 'me', changes: [change('status', 'waiting', 'confirmed')],
    record: { id: 's1', kind: 'photo', targetId: 'one', field: 'date', value: '1953-05', by: addressOf('eva'), byPersonId: 'cousin', status: 'confirmed' } }),
  h6: entry(6, { targetId: 'gone', label: 'Old house', action: 'deleted', by: addressOf('anna'), byPersonId: 'me', record: { description: 'Old house', dateOfPhoto: '1931' } }),
  h7: entry(7, { kind: 'member', targetId: addressOf('jan'), label: addressOf('jan'), by: addressOf('anna'), byPersonId: 'me', changes: [change('role', 'relative', 'editor')] }),
  h8: entry(8, { kind: 'settings', targetId: 'settings', label: 'settings', by: addressOf('anna'), byPersonId: 'me', changes: [change('ai.keys.gemini', 'set', 'set')] }),
  h9: entry(9, { kind: 'family', targetId: 'f3', label: 'Uncle Novák, Cousin Novák', targets: ['family:f3', 'person:uncle', 'person:cousin'], changes: [change('childIds', [], ['cousin'])] }),
  h10: entry(10, { kind: 'document', targetId: 'letter', label: 'Letter', changes: [change('description', '', 'Word '.repeat(100))] }),
};
const clean = records => JSON.parse(JSON.stringify(records));
const data = (history = HISTORY, extra = {}) => archive({ photos: { one: photo('one', { description: 'Garden', dateOfPhoto: '1953' }) }, documents: { letter: letter('letter') }, history: clean(history), ...extra });
const list = page => page.getByRole('list', { name: 'Changes', exact: true });
const items = page => list(page).locator(':scope > li');
const openPhotoHistory = async page => {
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).check();
  await page.locator('.rk-gallery img').first().click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
};
const openAll = async page => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Configuration', exact: true }).getByRole('button', { name: 'Change history', exact: true }).click();
};

test('a photo shows who changed what, and when, newest first', async ({ page }) => {
  await openCloudApp(page, { data: data(), role: 'editor' });
  await openPhotoHistory(page);
  await expect(items(page)).toHaveCount(5);
  await expect(items(page).nth(0)).toContainText('Suggested by Cousin Novák (? - ?), confirmed by Me Novák (? - ?)');
  await expect(items(page).nth(0)).toContainText('Date: May 1953');
  await expect(items(page).nth(1)).toContainText('Automatically');
  await expect(items(page).nth(1)).toContainText('People: nothing → Uncle Novák');
  await expect(items(page).nth(1)).toContainText('somethingNew: 1 → 2'); // a field without a name of its own
  await expect(items(page).nth(2)).toContainText(addressOf('jan'));
  await expect(items(page).nth(2)).toContainText('with Claude');
  await expect(items(page).nth(2)).toContainText('Place: nothing → Nitra');
  await expect(items(page).nth(3)).toContainText('Cousin Novák (? - ?)');
  await expect(items(page).nth(3)).toContainText('Date: 1950 → 1953');
  await expect(items(page).nth(3)).toContainText('3 November 2026');
  await expect(items(page).nth(4)).toContainText('How it was when the history began');
});

test('photos called separate shots are named, not numbered', async ({ page }) => {
  const history = { h1: entry(1, { changes: [change('separateFrom', undefined, ['two'])] }), h2: entry(2, { changes: [change('separateFrom', ['two'], ['two', 'gone'])] }) };
  await openCloudApp(page, { data: data(history, { photos: { one: photo('one', { description: 'Garden' }), two: photo('two', { description: 'Orchard' }) } }) });
  await openAll(page);
  await expect(items(page).nth(1)).toContainText('Separate shots: nothing → Orchard');
  await expect(items(page).nth(0)).toContainText('…');
  await expect(items(page).nth(0)).not.toContainText('gone');
});

test('the photo that another one is a better scan of is named, also after the two were joined', async ({ page }) => {
  const history = { h1: entry(1, { changes: [change('rescanOf', undefined, 'two')] }), h2: entry(2, { changes: [change('rescanOf', 'old', undefined)] }) };
  await openCloudApp(page, { data: data(history, { photos: { one: photo('one', { description: 'Garden', mergedIds: ['old'] }), two: photo('two', { description: 'Orchard' }) } }) });
  await openAll(page);
  await expect(items(page).nth(1)).toContainText('Better scan of: nothing → Orchard');
  await expect(items(page).nth(0)).toContainText('Better scan of: Garden → nothing');
});

test('the scans of a photo are named by their files', async ({ page }) => {
  const scan = (id, fileName) => ({ id, fileName, width: 80, height: 60, originalUrl: `https://example.invalid/${id}` });
  const history = { h1: entry(1, { changes: [change('mergedIds', undefined, ['joined-id']), change('otherScans', undefined, [scan('s1', 'print.tif'), scan('s2', 'better.tif')])] }) };
  await openCloudApp(page, { data: data(history) });
  await openAll(page);
  await expect(items(page)).toContainText('Other scans: nothing → print.tif, better.tif');
  await expect(items(page)).not.toContainText('joined-id'); // nobody knows a photo by its id
});

test('a document and a person have theirs', async ({ page }) => {
  await openCloudApp(page, { data: data(), role: 'editor' });
  await page.getByRole('link', { name: 'Family tree', exact: true }).first().click();
  await page.locator('[data-person-id="uncle"], .ft-node').filter({ hasText: 'Uncle' }).first().click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(items(page)).toHaveCount(1);
  await expect(items(page)).toContainText('Children: nothing → Cousin Novák');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).check();
  await page.locator('.doc-tile').click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(items(page)).toContainText('Description: nothing →');
  const rest = items(page).getByText('Word '.repeat(100).trim());
  await expect(rest).toBeHidden(); // long texts are folded
  await items(page).getByText('Show all').click();
  await expect(rest).toBeVisible();
});

test('the owner sees everything in Settings, also what is gone, people and keys', async ({ page }) => {
  await openCloudApp(page, { data: data() });
  await openAll(page);
  await expect(items(page)).toHaveCount(10);
  const gone = items(page).filter({ hasText: 'Old house' });
  await expect(gone).toContainText('Photo');
  await expect(gone).toContainText('Deleted');
  await gone.getByText('Details', { exact: true }).click();
  await expect(gone).toContainText('Date: 1931');
  await expect(items(page).filter({ hasText: addressOf('jan') }).first()).toContainText('Role: Relative → Editor');
  await expect(items(page).filter({ hasText: 'Gemini' })).toContainText('Key for Gemini: changed');
  await page.getByRole('combobox', { name: 'What', exact: true }).selectOption({ label: 'People with access' });
  await expect(items(page)).toHaveCount(1);
  await page.getByRole('combobox', { name: 'What', exact: true }).selectOption({ label: 'Photos' });
  await page.getByRole('combobox', { name: 'Who', exact: true }).selectOption({ label: 'Me Novák (? - ?)' });
  await expect(items(page)).toHaveCount(1);
  await expect(items(page)).toContainText('Old house');
});

test('a suggestion says which photo, document or person it is about', async ({ page }) => {
  const about = (at, kind, targetId, value) => entry(at, { kind: 'suggestion', targetId: `s${at}`, label: value, targets: [`suggestion:s${at}`, `${kind}:${targetId}`], action: 'created',
    record: { id: `s${at}`, kind, targetId, field: 'other', value, by: addressOf('eva'), byPersonId: 'cousin', status: 'waiting' } });
  await openCloudApp(page, { data: data({ a: about(1, 'photo', 'one', 'First'), b: about(2, 'document', 'letter', 'Second'), c: about(3, 'person', 'uncle', 'Third'), d: about(4, 'photo', 'gone', 'Fourth') }) });
  await openAll(page);
  const row = text => items(page).filter({ hasText: text });
  await expect(row('First')).toContainText('Suggestion · Photo: Garden');
  await expect(row('Second')).toContainText('Suggestion · Document: Letter');
  await expect(row('Third')).toContainText('Suggestion · Person: Uncle Novák (? - ?)');
  await expect(row('Fourth')).toContainText('Suggestion · Photo: No longer in the archive');
});

test('an editor is not shown people and settings', async ({ page }) => {
  const { server } = await openCloudApp(page, { data: data(), role: 'editor' });
  await openAll(page);
  await expect(items(page)).toHaveCount(8);
  await expect(page.getByRole('combobox', { name: 'What', exact: true }).getByRole('option', { name: 'People with access' })).toHaveCount(0);
  const asked = server.sent.filter(text => text.includes('"collectionId":"history"'));
  expect(asked.length).toBeGreaterThan(0);
  for (const query of asked) { expect(query).toContain('"op":"IN"'); expect(query).not.toContain('"member"'); }
});

test('a relative finds no history anywhere', async ({ page }) => {
  await openCloudApp(page, { data: data(), role: 'relative' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Configuration', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /history/i })).toHaveCount(0);
});

test('more than 30 changes come in parts, also when many were saved at once', async ({ page }) => {
  await openCloudApp(page, { data: data(Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`x${String(i).padStart(2, '0')}`, entry(Math.floor(i / 40), { label: `Photo ${i}`, targetId: `n${i}` })]))) });
  await openAll(page);
  const more = page.getByRole('button', { name: 'Show older', exact: true });
  await expect(items(page)).toHaveCount(30);
  await more.click();
  await expect(items(page)).toHaveCount(60);
  await more.click();
  await expect(items(page)).toHaveCount(70);
  await expect(more).toHaveCount(0);
  expect(new Set(await items(page).evaluateAll(elements => elements.map(element => element.textContent.match(/Photo \d+/)[0]))).size).toBe(70);
});

test('without a connection it says so and can be tried again', async ({ page }) => {
  const { server } = await openCloudApp(page, { data: data() });
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).check();
  await page.locator('.rk-gallery img').first().click();
  server.deniedLists = ['history'];
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The history could not be loaded.' })).toBeVisible();
  server.deniedLists = [];
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(items(page)).toHaveCount(5);
});

test('something without changes says so; an archive in the browser has no history', async ({ page }) => {
  await openCloudApp(page, { data: data({}) });
  await openPhotoHistory(page);
  await expect(page.getByText('No changes yet.', { exact: true })).toBeVisible();
  await page.evaluate(() => localStorage.setItem('ancestry-lens-settings', JSON.stringify({ language: 'en', storageType: 'local' })));
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Change history', exact: true })).toHaveCount(0);
});

test('changed internal notes are listed with their photo, for the whole archive and at the photo', async ({ page }) => {
  const change = { kind: 'notes', targetId: 'photo:one', targets: ['photo:one'], label: 'Album 4', action: 'changed', at: 1_760_000_000_000, by: null, via: 'app', changes: [{ field: 'notes', before: 'Album 3', after: 'Album 4' }], record: { notes: 'Album 4', kind: 'photo', targetId: 'one' } };
  await openCloudApp(page, { data: archive({ photos: { one: photo('one', { description: 'Garden' }) }, history: { change } }) });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Change history', exact: true }).click();
  const entry = page.getByRole('list', { name: 'Changes', exact: true }).locator(':scope > li');
  await expect(entry).toContainText('Internal notes · Photo: Garden');
  await expect(entry).toContainText('Internal notes: Album 3 → Album 4');
});

test('changed file details are listed with their photo, each scan with its own lines', async ({ page }) => {
  const history = { h1: entry(1, { kind: 'file', targets: ['photo:one'], changes: [change('scans.s1.comment', 'Lake', 'River'), change('scans.s2.comment', 'Hill', 'Wood')], record: { kind: 'photo', targetId: 'one', scans: { s1: { fileName: 'lake.tif' }, s2: { fileName: 'hill.tif' } } } }) };
  await openCloudApp(page, { data: data(history), role: 'editor' });
  await openAll(page);
  await expect(items(page)).toContainText('File details · Photo: Garden');
  await expect(items(page)).toContainText('Comment (lake.tif): Lake → River');
  await expect(items(page)).toContainText('Comment (hill.tif): Hill → Wood');
  await expect(items(page)).not.toContainText('scans.');
  await page.getByRole('combobox', { name: 'What', exact: true }).selectOption({ label: 'File details' });
  await expect(items(page)).toHaveCount(1);
});

for (const action of ['created', 'deleted']) test(`the file details of a ${action} entry can be read, those of each scan`, async ({ page }) => {
  const record = { kind: 'photo', targetId: 'one', scans: { s1: { fileName: 'lake.tif', comment: 'Lake', commentSource: 'ImageDescription', taken: '1975-07-12T14:05:00', gps: { latitude: 48.5, longitude: 17 } }, s2: { fileName: 'hill.tif', comment: 'Hill', keywords: ['boat', 'oar'] }, s3: null } };
  await openCloudApp(page, { data: data({ h1: entry(1, { kind: 'file', action, targets: ['photo:one'], record }) }), role: 'editor' });
  await openAll(page);
  await items(page).getByText('Details', { exact: true }).click();
  for (const line of ['File: lake.tif', 'Comment (lake.tif): Lake', 'Taken (lake.tif): July 12, 1975, 14:05', 'GPS latitude (lake.tif): 48.5', 'Comment (hill.tif): Hill', 'Keywords (hill.tif): boat, oar']) await expect(items(page).getByText(line, { exact: true })).toBeVisible();
  await expect(items(page)).not.toContainText(/scans\.|commentSource|ImageDescription/);
});

test('file details are named as in the photo editor, in Slovak too, and one scan needs no name', async ({ page }) => {
  const record = { kind: 'photo', targetId: 'one', scans: { s1: { fileName: 'lake.tif' }, s2: { fileName: 'hill.tif' } } };
  const changes = [change('scans.s1.back', undefined, 'Pre Evu'), change('scans.s1.originalScan', undefined, 'img12'), change('scans.s1.camera.make', undefined, 'Vzor'), change('scans.s1.printSizeCalculated', true)];
  await openCloudApp(page, { data: data({ h1: entry(1, { kind: 'file', targets: ['photo:one'], changes, record }) }), role: 'editor', language: 'sk' });
  await page.getByRole('button', { name: 'Nastavenia', exact: true }).click();
  await page.getByRole('dialog', { name: 'Konfigurácia', exact: true }).getByRole('button', { name: 'História zmien', exact: true }).click();
  const shown = page.getByRole('list', { name: 'Zmeny', exact: true }).locator(':scope > li');
  await expect(shown).toContainText('Text na rube: nič → Pre Evu');
  await expect(shown).toContainText('Číslo pôvodného skenu: nič → img12');
  await expect(shown).toContainText('Fotoaparát: nič → Vzor');
  await expect(shown).not.toContainText(/printSize|lake\.tif/);
});

test('a scan whose entry has no file name is named as in its photo', async ({ page }) => {
  const changes = [change('scans.one-legacy-v1.back', undefined, 'Pre Evu'), change('scans.s2.back', undefined, 'Pre Evu')];
  const photos = { one: photo('one', { description: 'Garden', otherScans: [{ id: 's2', originalUrl: photo('one').originalUrl, fileName: 'other.png' }] }) };
  await openCloudApp(page, { data: data({ h1: entry(1, { kind: 'file', targets: ['photo:one'], changes, record: { kind: 'photo', targetId: 'one', scans: { 'one-legacy-v1': { back: 'Pre Evu' }, s2: { back: 'Pre Evu' } } } }) }, { photos }), role: 'editor' });
  await openAll(page);
  for (const file of ['one.png', 'other.png']) await expect(items(page)).toContainText(`Text on the back (${file}): nothing → Pre Evu`);
});

test('a scan that was taken away is named by what it was, and one stored as nothing does no harm', async ({ page }) => {
  const changes = [change('scans.s1.comment', 'Lake', 'River'), change('scans.s2.comment', 'Hill'), change('scans.s2.fileName', 'hill.tif'), change('scans.s3', null)];
  await openCloudApp(page, { data: data({ h1: entry(1, { kind: 'file', targets: ['photo:one'], changes, record: { kind: 'photo', targetId: 'one', scans: { s1: { fileName: 'lake.tif' } } } }) }), role: 'editor' });
  await openAll(page);
  await expect(items(page)).toContainText('Comment (lake.tif): Lake → River');
  await expect(items(page)).toContainText('Comment (hill.tif): Hill → nothing');
  await expect(items(page)).toContainText('File: hill.tif → nothing');
  await expect(items(page)).not.toContainText('s3');
});

test('a portrait replaced by a cropped one is one line', async ({ page }) => {
  const changes = [change('avatarCrop.x', undefined, 1), change('avatarCrop.y', undefined, 2), change('avatarPhotoId', 'a', 'b')];
  await openCloudApp(page, { data: data({ h1: entry(1, { kind: 'person', targetId: 'uncle', targets: ['person:uncle'], changes }) }) });
  await openAll(page);
  await expect(items(page).getByText('Portrait:')).toHaveCount(1);
});

for (const width of [1280, 375]) test(`fits ${width} px in Slovak`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await openCloudApp(page, { data: data(), language: 'sk' });
  await page.getByRole('button', { name: 'Nastavenia', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Konfigurácia', exact: true });
  await dialog.getByRole('button', { name: 'História zmien', exact: true }).click();
  await expect(dialog.getByRole('list', { name: 'Zmeny', exact: true }).locator(':scope > li')).toHaveCount(10);
  await expect(dialog).toContainText('Dátum: 1950 → 1953');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await dialog.evaluate(element => element.getBoundingClientRect().right - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await dialog.getByRole('list', { name: 'Zmeny', exact: true }).evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});
