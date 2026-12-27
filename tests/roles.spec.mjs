import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp, PROJECT, photo } from './cloud-app.mjs';

const editSwitch = page => page.getByRole('switch', { name: 'Edit mode', exact: true });
const openPhoto = page => page.getByRole('button', { name: /Garden|one\.png/ }).first().click();
const NO_PERMISSION = 'You no longer have permission to change this. Reload the page.';

test('a relative sees the photos and no Edit switch', async ({ page }) => {
  await openCloudApp(page, { role: 'relative' });
  await expect(page.getByRole('searchbox').first()).toBeVisible();
  await expect(editSwitch(page)).toHaveCount(0);
});

test('an editor has the Edit switch', async ({ page }) => {
  await openCloudApp(page, { role: 'editor' });
  await expect(editSwitch(page)).toBeVisible();
});

test('someone without a member record sees the denied page with their address', async ({ page }) => {
  const { server } = await openCloudApp(page, { role: null, waitFor: false });
  await expect(page.getByRole('alert')).toContainText('This account does not have access');
  await expect(page.getByRole('alert')).toContainText(addressOf('anna'));
  expect(server.sent.join('\n')).not.toContain('"photos"');
});

test('a relative\'s browser asks for nothing it may not have, and writes nothing', async ({ page }) => {
  const data = archive({ photos: { one: photo('one', { description: 'Garden', thumbnailUrl: undefined, thumbnailSource: undefined }) } });
  for (const field of ['thumbnailUrl', 'thumbnailSource']) delete data[PROJECT].photos.one[field];
  const { server } = await openCloudApp(page, { role: 'relative', data });
  await page.waitForTimeout(2500); // longer than background work waits
  expect(server.sent.join('\n')).toContain('"photos"');
  for (const name of ['photoIndexes', 'archive/settings', 'archive/treeSuggestions']) expect(server.sent.join('\n')).not.toContain(name);
  expect(server.written).toEqual([]);
});

test('the visit is noted once a day', async ({ page }) => {
  const data = archive({ members: { [addressOf('anna')]: { role: 'relative', personId: 'me', addedAt: 1 } } });
  const { server } = await openCloudApp(page, { data });
  await expect.poll(() => server.written).toEqual([{ path: `members/${addressOf('anna')}`, fields: { lastSeenAt: expect.any(Number) } }]);
  await page.reload();
  await page.locator('.rk-gallery img').first().waitFor();
  await page.waitForTimeout(500);
  expect(server.written).toHaveLength(1);
});

test('offline, the last known role still applies', async ({ page }) => {
  test.setTimeout(60_000);
  const { server } = await openCloudApp(page, { role: 'relative' });
  server.online = false;
  await page.reload();
  await expect(page.locator('.rk-gallery img').first()).toBeVisible({ timeout: 40_000 });
  await expect(editSwitch(page)).toHaveCount(0);
});

const groups = async page => {
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  return page.getByRole('group', { name: 'From the family tree', exact: true }).locator('label').allTextContents();
};
test('the sides in the People filter are those of the linked person', async ({ page }) => {
  await openCloudApp(page, { role: 'relative', personId: 'cousin' });
  expect((await groups(page)).join()).not.toContain('mother');
});
test('a member whose person is not in the tree gets in and sees the sides of the starting person', async ({ page }) => {
  await openCloudApp(page, { role: 'relative', personId: 'gone' });
  expect((await groups(page)).join().toLowerCase()).toContain('mother');
});

test('a save refused after a role change says so and shows the stored value again', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor' });
  await openPhoto(page);
  const description = page.getByRole('textbox', { name: 'Description', exact: true });
  await expect(description).toHaveValue('Garden');
  server.denied = true;
  await description.fill('Orchard');
  await description.blur();
  await expect(page.getByRole('alert').filter({ hasText: NO_PERMISSION }).last()).toBeVisible();
  await expect(description).toHaveValue('Garden');
  expect(records.photos.one.description).toBe('Garden');
});

test('every save is signed, and what is deleted is marked first', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'owner', data: archive({ photos: { one: photo('one', { description: 'Garden', people: ['Me Novák'], personIds: ['me'] }), two: photo('two', { uploadDate: 0 }) } }) });
  const result = await page.evaluate(async () => {
    const { storageService: storage } = await import('/services/storageService.ts');
    const { updateFamilyMember } = await import('/utils/familyTree.ts');
    const { treeEdit } = await import('/utils/treeChanges.ts');
    const photos = await storage.loadPhotos(), one = photos.find(item => item.id === 'one'), key = storage.archiveKey();
    const saved = await storage.savePhoto({ ...one, dateOfPhoto: '1951', tags: ['a'] }, one, one);
    await storage.changePhoto(key, 'one', stored => ({ ...stored, location: 'Trnava' }));
    await storage.savePhoto({ ...one, id: 'new', originalUrl: one.originalUrl });
    const tree = await storage.loadFamilyTree();
    const { name, ...person } = tree.people.find(item => item.id === 'me');
    await storage.editFamilyTree(treeEdit(tree, updateFamilyMember(tree, 'me', { ...person, firstName: 'Myself' })));
    const [document] = await storage.loadDocuments();
    await storage.saveDocument({ ...document, name: 'Card' }, key, document);
    await storage.saveDocument({ ...document, name: 'Card', pages: [...document.pages].reverse() }, key, { ...document, name: 'Card' });
    await storage.saveDocument({ ...document, id: 'other', pages: [] });
    await storage.saveTreeSuggestions({ suggestions: [] });
    await storage.saveSharedAiSettings({ keys: { gemini: 'k' } });
    await storage.deletePhoto('two');
    await storage.deleteDocument('other');
    const loaded = [saved, ...await storage.loadPhotos(), await storage.refreshPhoto('one'), await storage.loadFamilyTree(), ...await storage.loadDocuments()];
    return loaded.flatMap(item => Object.keys(item)).filter(key => ['changedBy', 'changedVia', 'deletingBy'].includes(key));
  });
  expect(result).toEqual([]); // the app's own objects never carry the signature
  const me = addressOf('anna');
  const changes = server.written.filter(({ path, deleted }) => !deleted && !/^(photoIndexes|members)\//.test(path));
  expect(changes.length).toBeGreaterThan(9);
  for (const change of changes) expect(change).toMatchObject({ fields: { changedBy: me, changedVia: 'app' } });
  for (const path of ['photos/two', 'documents/other']) {
    const last = server.written.filter(item => item.path === path).slice(-2);
    expect(last).toEqual([{ path, fields: { deletingBy: me, changedBy: me, changedVia: 'app' } }, { path, deleted: true }]);
  }
  expect(records.photos.one).toMatchObject({ people: ['Myself Novák'], dateOfPhoto: '1951', location: 'Trnava', tags: ['a'] });
});

test('in an open document or person, too, it says that the role was changed', async ({ page }) => {
  const { server, records } = await openCloudApp(page, { role: 'editor' });
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  const editor = page.getByRole('dialog', { name: 'Document details', exact: true });
  await expect(editor).toBeVisible();
  server.denied = true;
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Orchard');
  await editor.getByRole('textbox', { name: 'Description', exact: true }).blur();
  await expect(editor.getByRole('alert')).toHaveText(NO_PERMISSION);
  expect(records.documents.letter.description).toBe('');
});

test('a person refused after a role change says why in their form', async ({ page }) => {
  const { server } = await openCloudApp(page, { role: 'editor' });
  await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
  const details = page.locator('#family-tree-details');
  await details.getByRole('button', { name: 'Edit details', exact: true }).click();
  server.denied = true;
  await details.getByRole('textbox', { name: 'First name', exact: true }).fill('Other');
  await details.getByRole('button', { name: 'Save person', exact: true }).click();
  await expect(details.getByRole('alert')).toHaveText(NO_PERMISSION);
});
