import { test, expect } from '@playwright/test';

const DATED = 30; // more than one gallery batch (24)

async function openArchive(page) {
  await page.goto('/');
  await page.evaluate(async count => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    for (let index = 0; index < count; index++) {
      await storageService.savePhoto({
        id: `dated-${index}`, fileName: `old${index}.png`, originalUrl: canvas.toDataURL(), uploadDate: index + 1, dateOfPhoto: String(1950 + index),
        description: `Dated ${index}`, people: [], tags: [], faceTags: [], isRestoring: false,
      });
    }
  }, DATED);
  await page.reload();
  await expect(page.getByText(`Photos shown: 24 / ${DATED}`)).toBeVisible();
}

async function upload(page, names) {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 60, 40);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await expect(page.locator('input[type=file]')).toBeEnabled();
  await page.locator('input[type=file]').setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') })));
  await expect(page.getByRole('status')).toContainText(`Saved: ${names.length} / ${names.length}`);
}

const cards = page => page.locator('.rk-grid img');
const showAll = page => page.getByRole('button', { name: 'Show all photos', exact: true });

test('an import opens on the new photos, even when a search was active, and one button returns to all', async ({ page }) => {
  await openArchive(page);
  await page.getByRole('searchbox').fill('Dated 3');
  await upload(page, ['img901.png', 'img902.png']);
  await expect(page.getByText('Newly uploaded photos: 2')).toBeVisible();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.getByRole('searchbox')).toHaveValue('');

  await showAll(page).click();
  await expect(showAll(page)).toHaveCount(0);
  await expect(page.getByText(`/ ${DATED + 2}`)).toBeVisible();
  await expect(cards(page).first()).toHaveAttribute('alt', 'Dated 0'); // the usual order is unchanged
});

test('a second import shows only its own photos', async ({ page }) => {
  await openArchive(page);
  await upload(page, ['img901.png', 'img902.png']);
  await upload(page, ['img903.png']);
  await expect(page.getByText('Newly uploaded photos: 1')).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
});

test('searching leaves the new photos and finds photos by file name', async ({ page }) => {
  await openArchive(page);
  await upload(page, ['img901.png', 'img902.png']);
  await page.getByRole('searchbox').fill('Dated 29');
  await expect(showAll(page)).toHaveCount(0);
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole('searchbox').fill('IMG902');
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole('searchbox').fill('');
  await expect(page.getByText(`/ ${DATED + 2}`)).toBeVisible();
});
