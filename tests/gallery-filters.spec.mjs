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

test('gallery filters by place, case-insensitively, and by year range', async ({ page }) => {
  await seed(page);
  const places = page.getByRole('combobox', { name: 'All places', exact: true });
  await expect(places.locator('option')).toHaveText(['All places', 'Gbely', 'Kunovská priehrada', 'Senica']);
  await places.selectOption('Senica');
  await expect.poll(() => shown(page)).toEqual(['Filter senica-1968', 'Filter senica-1987']);
  await places.selectOption('');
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
