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
  await page.getByRole('switch', { name: 'Edit mode', exact: true }).click();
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
