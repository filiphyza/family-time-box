import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import ts from 'typescript';

const transpile = path => ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const datesUrl = moduleUrl(transpile('../utils/photoDates.ts').replace("'./partialDates'", JSON.stringify(moduleUrl(transpile('../utils/partialDates.ts')))));
const { photoComparator, parsePhotoSort, defaultPhotoSort } = await import(moduleUrl(transpile('../utils/photoSort.ts')
  .replace("'./photoDates'", JSON.stringify(datesUrl)).replace("'./locations'", JSON.stringify(moduleUrl(transpile('../utils/locations.ts'))))));

const records = [
  { id: 'senica-late', location: ' senica ', dateOfPhoto: '1990', uploadDate: 5 },
  { id: 'cadca', location: 'Čadca', dateOfPhoto: '1970-05', uploadDate: 2 },
  { id: 'nowhere', location: '  ', dateOfPhoto: '1980', uploadDate: 4 },
  { id: 'undated', dateOfPhoto: '', uploadDate: 3, location: 'Cífer' },
  { id: 'senica-early', location: 'Senica', dateOfPhoto: '1960', uploadDate: 1 },
];
const order = (field, direction) => [...records].sort(photoComparator({ field, direction }, 'sk')).map(photo => photo.id);

test('date sorts both ways with undated photos last', () => {
  expect(order('date', 'asc')).toEqual(['senica-early', 'cadca', 'nowhere', 'senica-late', 'undated']);
  expect(order('date', 'desc')).toEqual(['senica-late', 'nowhere', 'cadca', 'senica-early', 'undated']);
});

test('location sorts both ways: Slovak alphabet, one place however it is written, oldest first inside it, no place last', () => {
  expect(order('location', 'asc')).toEqual(['undated', 'cadca', 'senica-early', 'senica-late', 'nowhere']);
  expect(order('location', 'desc')).toEqual(['senica-early', 'senica-late', 'cadca', 'undated', 'nowhere']);
});

test('upload date sorts both ways', () => {
  expect(order('upload', 'asc')).toEqual(['senica-early', 'cadca', 'undated', 'nowhere', 'senica-late']);
  expect(order('upload', 'desc')).toEqual(['senica-late', 'nowhere', 'undated', 'cadca', 'senica-early']);
});

test('a missing or damaged stored choice falls back to oldest first', () => {
  for (const stored of [null, '', '{', 'null', '{"field":"size","direction":"asc"}', '{"field":"date"}']) expect(parsePhotoSort(stored)).toEqual(defaultPhotoSort);
  expect(parsePhotoSort('{"field":"upload","direction":"desc"}')).toEqual({ field: 'upload', direction: 'desc' });
});

const seed = async page => {
  await page.goto('/');
  await page.evaluate(async photos => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    for (const photo of photos) await storageService.savePhoto({
      ...photo, fileName: `${photo.id}.png`, originalUrl: canvas.toDataURL(),
      description: photo.id, people: [], tags: [], faceTags: [], isRestoring: false,
    });
  }, records);
  await page.reload();
};
const expectOrder = (page, ids) => expect.poll(() => page.locator('main .rk-grid img').evaluateAll(images => images.map(image => image.alt))).toEqual(ids);

test('the gallery is sorted from the toolbar, the viewer follows, and the choice survives a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seed(page);
  const field = page.getByRole('combobox', { name: 'Sort by', exact: true });
  const direction = name => page.getByRole('button', { name: `Sort order: ${name}`, exact: true });
  await expect(field).toHaveValue('date');
  await expectOrder(page, ['senica-early', 'cadca', 'nowhere', 'senica-late', 'undated']);
  await direction('Oldest first').click();
  await expectOrder(page, ['senica-late', 'nowhere', 'cadca', 'senica-early', 'undated']);

  await field.selectOption('location');
  await expect(direction('A to Z')).toBeVisible();
  await direction('A to Z').click();
  await expect(direction('Z to A')).toBeVisible();

  await field.selectOption('upload');
  await expect(direction('Newest first')).toBeVisible();
  const newest = ['senica-late', 'nowhere', 'undated', 'cadca', 'senica-early'];
  await expectOrder(page, newest);
  await page.reload();
  await expect(field).toHaveValue('upload');
  await expectOrder(page, newest);

  await page.getByRole('switch', { name: 'Edit mode', exact: true }).setChecked(false);
  await page.getByRole('img', { name: 'senica-late', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Photo viewer', exact: true }).getByRole('img', { name: 'nowhere', exact: true })).toBeVisible();
});

test('on a phone sorting is in the filter panel', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await seed(page);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('upload');
  await page.getByRole('button', { name: 'Sort order: Newest first', exact: true }).click();
  await expectOrder(page, ['senica-early', 'cadca', 'undated', 'nowhere', 'senica-late']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
