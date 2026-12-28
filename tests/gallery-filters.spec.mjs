import { test, expect } from '@playwright/test';

const seed = async page => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    const originalUrl = canvas.toDataURL();
    const records = [
      { id: 'senica-1968', dateOfPhoto: '1968-07', location: 'Senica' },
      { id: 'senica-1987', dateOfPhoto: '1987', location: ' senica ' },
      { id: 'dam-1975', dateOfPhoto: '1975-03-08', location: 'Kunovská priehrada' },
      { id: 'undated', dateOfPhoto: '', location: 'Gbely' },
    ];
    for (const record of records) {
      await storageService.savePhoto({ ...record, fileName: `${record.id}.png`, originalUrl, uploadDate: 1,
        description: `Filter ${record.id}`, people: [], tags: ['hidden-tag'], faceTags: [], isRestoring: false });
    }
  });
  await page.reload();
};
const shown = page => page.locator('main img').evaluateAll(images => images.map(image => image.alt));

test('gallery filters by several places, case-insensitively, and by year range', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  const places = page.getByRole('group', { name: 'All places', exact: true });
  await expect(places.getByRole('checkbox')).toHaveCount(3);
  expect(await places.locator('label').allInnerTexts()).toEqual(['Gbely', 'Kunovská priehrada', 'Senica']);
  await places.getByRole('checkbox', { name: 'Senica', exact: true }).check();
  await expect.poll(() => shown(page)).toEqual(['Filter senica-1968', 'Filter senica-1987']);
  await places.getByRole('checkbox', { name: 'Gbely', exact: true }).check(); // any of the chosen places
  await expect.poll(() => shown(page)).toEqual(['Filter senica-1968', 'Filter senica-1987', 'Filter undated']);
  await expect(page.getByRole('button', { name: 'All places', exact: true })).toContainText('Senica +1');
  await places.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(places).toHaveCount(0);
  await page.getByRole('spinbutton', { name: 'From year', exact: true }).fill('1970');
  await page.getByRole('spinbutton', { name: 'To year', exact: true }).fill('1980');
  await expect.poll(() => shown(page)).toEqual(['Filter dam-1975']);
  await page.getByRole('spinbutton', { name: 'To year', exact: true }).fill('');
  await expect.poll(() => shown(page)).toEqual(['Filter dam-1975', 'Filter senica-1987']);
});

test('tags are hidden: not filterable or searchable', async ({ page }) => {
  await seed(page);
  await expect(page.getByRole('combobox', { name: 'All Tags', exact: true })).toHaveCount(0);
  await page.getByPlaceholder('Search memories, people, places...').fill('hidden-tag');
  await expect(page.locator('main img')).toHaveCount(0);
  await page.getByPlaceholder('Search memories, people, places...').fill('priehrada');
  await expect.poll(() => shown(page)).toEqual(['Filter dam-1975']);
});

test('the location field suggests places already used in the archive', async ({ page }) => {
  await seed(page);
  await page.getByRole('img', { name: 'Filter undated', exact: true }).click();
  const location = page.getByRole('combobox', { name: 'Location', exact: true });
  const listId = await location.getAttribute('list');
  expect(listId).toBeTruthy();
  const suggestions = await page.locator(`datalist[id="${listId}"] option`).evaluateAll(options => options.map(option => option.value));
  expect(suggestions).toEqual(['Gbely', 'Kunovská priehrada', 'Senica']);
  await expect(page.getByPlaceholder('Add tag (e.g. Vacation)...')).toHaveCount(0);
});

test('the people filter takes several people', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    const originalUrl = canvas.toDataURL();
    for (const [id, people] of [['anna', ['Anna']], ['ján', ['Ján']], ['both', ['Anna', 'Ján']], ['nobody', []]]) {
      await storageService.savePhoto({ id, fileName: `${id}.png`, originalUrl, uploadDate: 1, dateOfPhoto: '', description: `People ${id}`,
        people, tags: [], faceTags: [], isRestoring: false });
    }
  });
  await page.reload();
  await page.getByRole('button', { name: 'All people', exact: true }).click();
  const people = page.getByRole('group', { name: 'All people', exact: true });
  await people.getByRole('checkbox', { name: 'Anna', exact: true }).check();
  await expect(page.locator('main img')).toHaveCount(2);
  await people.getByRole('checkbox', { name: 'Ján', exact: true }).check();
  await expect(page.locator('main img')).toHaveCount(3);
  expect(await page.locator('main img').evaluateAll(images => images.map(image => image.alt).sort())).toEqual(['People anna', 'People both', 'People ján']);
});

test('family groups from the tree tick their people in the People filter', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const person = (id, name, relationshipGender) => ({ id, name, relationshipGender });
    await storageService.saveFamilyTree({
      rootId: 'me',
      people: [person('me', 'Filip', 'male'), person('dad', 'Ján', 'male'), person('mum', 'Mária', 'female'), person('sis', 'Eva', 'female'),
        person('grandpa', 'Štefan', 'male'), person('grandma', 'Anna', 'female'), person('wife', 'Zuzana', 'female'),
        person('inlaw', 'Oľga', 'female'), person('son', 'Peter', 'male')],
      families: [
        { id: 'f1', parentIds: ['dad', 'mum'], childIds: ['me', 'sis'] },
        { id: 'f2', parentIds: ['grandpa'], childIds: ['dad'] },
        { id: 'f3', parentIds: ['grandma'], childIds: ['mum'] },
        { id: 'f4', parentIds: ['me', 'wife'], childIds: ['son'] },
        { id: 'f5', parentIds: ['inlaw'], childIds: ['wife'] },
      ],
    });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    const originalUrl = canvas.toDataURL();
    for (const name of ['Filip', 'Ján', 'Mária', 'Eva', 'Štefan', 'Anna', 'Zuzana', 'Oľga', 'Peter']) {
      await storageService.savePhoto({ id: `photo-${name}`, fileName: `${name}.png`, originalUrl, uploadDate: 1, dateOfPhoto: '1990',
        location: '', description: name, people: [name], tags: [], faceTags: [], isRestoring: false });
    }
  });
  await page.reload();
  await expect.poll(() => shown(page)).toHaveLength(9);

  const filterButton = page.getByRole('button', { name: 'All people', exact: true });
  await filterButton.click();
  const groups = page.getByRole('group', { name: 'From the family tree', exact: true });
  const group = label => groups.getByRole('checkbox', { name: label });
  await expect(groups.locator('label')).toHaveText(['All family members9', "My mother's family2", "My father's family2", 'My family3', "My wife's family2"]);

  await group("My wife's family").check();
  await expect.poll(async () => (await shown(page)).sort()).toEqual(['Oľga', 'Zuzana']);
  await expect(filterButton).toHaveText("My wife's family");

  await group("My mother's family").check();
  await expect.poll(async () => (await shown(page)).sort()).toEqual(['Anna', 'Mária', 'Oľga', 'Zuzana']);
  await group("My wife's family").uncheck();
  await expect.poll(async () => (await shown(page)).sort()).toEqual(['Anna', 'Mária']);

  // Unticking one person leaves the group half-ticked.
  await page.getByRole('group', { name: 'All people', exact: true }).getByRole('checkbox', { name: 'Anna (? - ?)', exact: true }).uncheck();
  expect(await group("My mother's family").evaluate(input => input.indeterminate)).toBe(true);

  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await group('My family').check();
  await expect.poll(async () => (await shown(page)).sort()).toEqual(['Filip', 'Peter', 'Zuzana']); // me, my wife and our children
  await group('All family members').check();
  await expect.poll(() => shown(page)).toHaveLength(9);
  await expect(filterButton).toHaveText('All family members');
});

test('one button resets the search and every filter, and leaves the order alone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seed(page);
  // The Slovak toolbar is the widest: the button must not push it to a second row.
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' }); });
  await page.reload();
  const toolbar = page.locator('.rk-gallery > .sticky');
  const { height } = await toolbar.boundingBox();
  await page.getByRole('searchbox').fill('Filter');
  await expect(page.getByRole('button', { name: 'Zrušiť všetky filtre', exact: true })).toBeVisible();
  expect((await toolbar.boundingBox()).height).toBe(height);
  await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'en' }); });
  await page.goto('/');
  const reset = page.getByRole('button', { name: 'Reset all filters', exact: true });
  await expect(reset).toHaveCount(0); // nothing to reset
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('upload');
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  await page.getByRole('group', { name: 'All places', exact: true }).getByRole('checkbox', { name: 'Senica', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.getByRole('spinbutton', { name: 'From year', exact: true }).fill('1980');
  await page.getByRole('searchbox').fill('Filter');
  await expect.poll(() => shown(page)).toEqual(['Filter senica-1987']);
  await reset.click();
  await expect(page.locator('main img')).toHaveCount(4);
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await expect(page.getByRole('spinbutton', { name: 'From year', exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'All places', exact: true })).toHaveText('All places');
  await expect(page.getByRole('combobox', { name: 'Sort by', exact: true })).toHaveValue('upload');
  await expect(reset).toHaveCount(0);

  await page.getByRole('searchbox').fill('nothing like this');
  await expect(page.locator('main img')).toHaveCount(0);
  await page.locator('main').getByRole('button', { name: 'Reset all filters', exact: true }).last().click(); // under "No photos found."
  await expect(page.locator('main img')).toHaveCount(4);
});
