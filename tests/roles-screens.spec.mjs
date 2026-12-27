import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp, photo, PROJECT, TREE } from './cloud-app.mjs';

const SERIES = { id: 's', name: 'Trip' };
const filled = () => archive({
  photos: { one: photo('one', { description: 'Garden', dateOfPhoto: '1950', people: ['Me Novák'], personIds: ['me'], restoredUrl: photo('x').originalUrl }), two: photo('two', { description: 'Lake', series: SERIES }), three: photo('three', { description: 'Hill', series: SERIES }) },
  archive: { familyTree: structuredClone(TREE), treeSuggestions: { suggestions: [] } },
});
const page1 = page => page.getByRole('button', { name: 'Photos', exact: true }).first().click();
const openTree = async (page, title = 'Family tree') => { await page.getByRole('button', { name: title, exact: true }).first().click(); await page.getByTestId('family-tree-canvas').or(page.locator('.ft-empty')).waitFor(); };
const openDocuments = page => page.getByRole('button', { name: 'Documents', exact: true }).first().click();
const none = async (page, names) => { for (const name of names) await expect(page.getByRole('button', { name }), String(name)).toHaveCount(0); };
const openPhoto = (page, name = /Garden/) => page.getByRole('button', { name }).first().click();
const card = (page, name) => page.getByRole('button', { name: `Select ${name}`, exact: true });

test.describe('a relative', () => {
  test('has nothing to change photos with, but can look around', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: filled(), settings: { groupSeries: true } });
    await none(page, [/^Upload/, 'Select', 'Review', 'Choose what to review', 'Jobs']);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.locator('[data-series="s"]').click();
    await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible();
    await none(page, ['Edit series']);
    await expect(page.locator('.rk-gallery [draggable="true"]')).toHaveCount(0);
    await page1(page);
    await page.getByRole('searchbox').first().fill('Garden');
    await expect(page.locator('.rk-title-meta')).toContainText('1 photo');
    await openPhoto(page);
    const viewer = page.getByRole('dialog', { name: 'Photo viewer', exact: true });
    await expect(viewer).toBeVisible();
    await none(page, ['Enhance / Edit']);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Slideshow', exact: true })).toBeVisible();
    await none(page, ['Enhance / Edit']);
  });

  test('is not offered an upload when a filter finds nothing', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: filled() });
    await page.getByRole('searchbox').first().fill('nothing like this');
    await expect(page.getByRole('heading', { name: 'No photos found.' })).toBeVisible();
    await none(page, [/^Upload/i]);
  });

  test('can only read documents', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: filled() });
    await openDocuments(page);
    await none(page, ['Add document']);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.locator('.doc-tile').click();
    const viewer = page.getByRole('dialog', { name: 'Document viewer', exact: true });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('searchbox').first().fill('nothing like this');
    await expect(page.getByRole('heading', { name: 'No documents found.' })).toBeVisible();
    await none(page, ['Add document']);
  });

  test('can only read the family tree', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: filled() });
    await openTree(page);
    await card(page, 'Father Novák').click();
    const details = page.locator('#family-tree-details');
    await expect(details.getByRole('heading', { name: /Father Novák/ })).toBeVisible();
    await none(page, [/^Change avatar/, 'Edit details', 'Add parent', 'Add spouse', 'Add child', /^Detach/, 'Delete person', /Suggestions/]);
    await expect(details).not.toContainText('Select a person to add');
    await details.getByRole('button', { name: 'Go to Grandpa Novák', exact: true }).click();
    await expect(details.getByRole('heading', { name: /Grandpa Novák/ })).toBeVisible();
    await page.getByTestId('tree-view-fan').click();
    await expect(page.getByTestId('family-fan')).toBeVisible();
    await none(page, [/^Add parent of/]);
    await expect(page.locator('.ft-canvas-hint')).not.toContainText('add a missing parent');
  });

  test('sees a text instead of the form that starts a tree', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: archive({ archive: {} }) });
    await openTree(page);
    await expect(page.getByText('The family tree is empty.', { exact: true })).toBeVisible();
    await expect(page.getByRole('combobox')).toHaveCount(0);
  });

  test('has settings only for the language, the appearance and the slideshow', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', data: filled() });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Configuration', exact: true });
    await expect(settings.getByRole('radiogroup', { name: 'Appearance' })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Slovenský', exact: true })).toBeVisible();
    await expect(settings.getByRole('spinbutton')).toHaveCount(1);
    await expect(settings.getByRole('checkbox')).toHaveCount(0);
    await expect(settings.getByRole('textbox')).toHaveCount(0);
    for (const text of ['AI services', 'Data Storage', 'Photo suggestions']) await expect(settings.getByText(text, { exact: true })).toHaveCount(0);
  });
});

test('signed out, the place of the archive can still be set', async ({ page }) => {
  await openCloudApp(page, { user: null, waitFor: false });
  await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Data Storage', exact: true })).toBeVisible();
});

test.describe('an editor', () => {
  test('changes a photo, but does not delete or replace it', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: filled() });
    await openPhoto(page);
    const description = page.getByRole('textbox', { name: 'Description', exact: true });
    await description.fill('Orchard');
    await description.blur();
    await expect.poll(() => records.photos.one.description).toBe('Orchard');
    await none(page, ['Delete photo', 'Replace original', /^(90|180)°/]);
    await expect(page.getByLabel('Replace original', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Remove (enhanced|restored)/ })).toBeVisible();
  });

  test('changes a document, but does not delete it or its pages', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', data: filled() });
    await openDocuments(page);
    await page.locator('.doc-tile').click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Card'); await page.getByRole('textbox', { name: 'Name', exact: true }).blur();
    await expect.poll(() => records.documents.letter.name).toBe('Card');
    await none(page, ['Delete document', /^(90|180)°/, /^Remove page/]);
    await expect(page.getByRole('button', { name: /^Move page later: 1/ })).toBeVisible();
  });

  test('changes people, but does not delete them', async ({ page }) => {
    await openCloudApp(page, { role: 'editor', data: filled() });
    await openTree(page);
    await card(page, 'Cousin Novák').click();
    await expect(page.locator('#family-tree-details').getByRole('button', { name: 'Edit details', exact: true })).toBeVisible();
    await none(page, ['Delete person']);
  });

  test('sees that the owner manages the AI services', async ({ page }) => {
    await openCloudApp(page, { role: 'editor', data: filled() });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Configuration', exact: true });
    await expect(settings.getByText('The owner manages the AI services.', { exact: true })).toBeVisible();
    await expect(settings.locator('input[type=password], #personal-gemini-key')).toHaveCount(0);
    await expect(settings.getByText('FLUX Kontext')).toHaveCount(0);
  });
});

test.describe('the tree is seen from the place of whoever is signed in', () => {
  test('a cousin is "You", next to their own father', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', personId: 'cousin', data: filled() });
    await openTree(page);
    await expect(card(page, 'Cousin Novák')).toHaveAttribute('aria-description', /^You\b/);
    await expect(card(page, 'Uncle Novák')).toHaveAttribute('aria-description', /^Father\b/);
    await expect(page.locator('#family-tree-details').getByRole('heading', { name: /Cousin Novák/ })).toBeVisible();
    const middle = await page.getByTestId('family-tree-canvas').boundingBox(), own = await card(page, 'Cousin Novák').boundingBox();
    expect(Math.abs(own.x + own.width / 2 - middle.x - middle.width / 2)).toBeLessThan(20);
    await page.getByTestId('tree-view-fan').click();
    await expect(page.locator('.ft-fan-root')).toHaveAttribute('data-person-id', 'cousin');
  });

  test('in Slovak they are "Vy"', async ({ page }) => {
    await openCloudApp(page, { role: 'relative', personId: 'cousin', data: filled(), language: 'sk' });
    await openTree(page, 'Rodokmeň');
    await expect(page.locator('[data-person-id="cousin"]').first()).toHaveAttribute('aria-description', /^Vy\b/);
  });

  test('an editor\'s change keeps the starting person of the archive', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', personId: 'cousin', data: filled() });
    await openTree(page);
    const details = page.locator('#family-tree-details');
    await details.getByRole('button', { name: 'Edit details', exact: true }).click();
    await details.getByRole('textbox', { name: 'First name', exact: true }).fill('Cousine');
    await details.getByRole('button', { name: 'Save person', exact: true }).click();
    await expect.poll(() => records.archive.familyTree.people.find(person => person.id === 'cousin').firstName).toBe('Cousine');
    expect(records.archive.familyTree.rootId).toBe('me');
    await expect(card(page, 'Cousine Novák')).toHaveAttribute('aria-description', /^You\b/);
  });

  const withoutStart = tree => archive({ archive: { familyTree: { ...structuredClone(TREE), rootId: null, ...tree }, treeSuggestions: { suggestions: [] } } });
  test('an editor needs no stored starting person: they see their own card and can add a relative', async ({ page }) => {
    const { records } = await openCloudApp(page, { role: 'editor', personId: 'cousin', data: withoutStart() });
    await openTree(page);
    await expect(card(page, 'Cousin Novák')).toHaveAttribute('aria-description', /^You\b/);
    await expect(page.getByRole('combobox', { name: 'Your name', exact: true })).toHaveCount(0);
    await page.locator('#family-tree-details').getByRole('button', { name: 'Add child', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add child' });
    await dialog.getByRole('combobox', { name: 'Person name', exact: true }).fill('Baby Novák');
    await dialog.getByRole('button', { name: 'Add person', exact: true }).click();
    await expect(card(page, 'Baby Novák')).toHaveAttribute('aria-description', /^(Son|Daughter|Child)\b/);
    await expect.poll(() => records.archive.familyTree.people.map(person => person.name)).toContain('Baby Novák');
    expect(records.archive.familyTree.rootId).toBeNull();
  });

  test('the form that starts a tree is for an empty tree', async ({ page }) => {
    await openCloudApp(page, { role: 'editor', personId: 'cousin', data: withoutStart({ people: [], families: [] }) });
    await openTree(page);
    await expect(page.getByRole('combobox', { name: 'Your name', exact: true })).toBeVisible();
  });
});

test.describe('someone with access stays in the tree', () => {
  const members = { [addressOf('anna')]: { role: 'owner', personId: 'me', addedAt: 1, lastSeenAt: Date.now() }, [addressOf('eva')]: { role: 'relative', personId: 'cousin', addedAt: 1 } };
  const remove = async (page, name) => {
    await openTree(page);
    await card(page, name).click();
    await page.locator('#family-tree-details').getByRole('button', { name: 'Delete person', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete person', exact: true }).click();
  };
  const people = records => records.archive.familyTree.people.map(person => person.id);

  test('the owner is told to change the access first', async ({ page }) => {
    const { records, server } = await openCloudApp(page, { data: { [PROJECT]: { ...filled()[PROJECT], members } } });
    await remove(page, 'Cousin Novák');
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('This person has access to the archive. Change that under People first.');
    expect(people(records)).toContain('cousin');
    expect(server.commits).toEqual([]);
  });

  test('nobody is deleted while the list of people cannot be read', async ({ page }) => {
    const { records, server } = await openCloudApp(page, { data: { [PROJECT]: { ...filled()[PROJECT], members } } });
    server.deniedLists = ['members'];
    await remove(page, 'Cousin Novák');
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    expect(people(records)).toHaveLength(6);
  });

  test('others can be deleted', async ({ page }) => {
    const { records } = await openCloudApp(page, { data: { [PROJECT]: { ...filled()[PROJECT], members: { [addressOf('anna')]: members[addressOf('anna')] } } } });
    await remove(page, 'Cousin Novák');
    await expect.poll(() => people(records)).not.toContain('cousin');
  });
});

for (const { width, height } of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) test(`the toolbars fit at ${width} px in Slovak`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await openCloudApp(page, { role: 'editor', data: filled(), language: 'sk' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (width === 1280) expect((await page.locator('.rk-gallery .sticky').boundingBox()).height).toBeLessThan(70);
});
