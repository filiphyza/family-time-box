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

const query = page => new URL(page.url()).search;
const UPLOAD = /^\?page=photos&edit&uploaded=[0-9a-z]+-[0-9a-z]+$/;

test('new uploads have an address: a reload, a new tab, an opened photo and Back keep them', async ({ page, context }) => {
  await openArchive(page);
  await upload(page, ['img901.png', 'img902.png']);
  await expect.poll(() => query(page)).toMatch(UPLOAD);
  const address = query(page);
  await page.reload();
  await expect(page.getByText('Newly uploaded photos: 2')).toBeVisible();
  await expect(cards(page)).toHaveCount(2);

  // A photo opened from here moves among the new ones, also after a reload.
  await cards(page).first().click();
  await expect.poll(() => query(page)).toMatch(/^\?photo=[^&]+&edit&uploaded=/);
  const first = query(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Delete photo' }).first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => query(page)).not.toBe(first);
  await page.keyboard.press('ArrowRight'); // the second is the last one
  await page.waitForTimeout(600);
  expect(query(page)).toMatch(/&uploaded=/);
  await page.goBack();
  await expect.poll(() => query(page)).toBe(address);
  await expect(cards(page)).toHaveCount(2);

  const other = await context.newPage();
  await other.goto(`/${address}`);
  await expect(other.getByText('Newly uploaded photos: 2')).toBeVisible();
  await other.close();

  await showAll(page).click();
  await expect.poll(() => query(page)).toBe('');
  await expect(page.getByText(`/ ${DATED + 2}`)).toBeVisible();
});

test('the address of an earlier upload still shows that one', async ({ page }) => {
  await openArchive(page);
  await upload(page, ['img901.png', 'img902.png']);
  await expect.poll(() => query(page)).toMatch(UPLOAD);
  const earlier = query(page);
  await upload(page, ['img903.png']);
  await expect(page.getByText('Newly uploaded photos: 1')).toBeVisible();
  await expect.poll(() => query(page)).not.toBe(earlier);
  expect(query(page)).toMatch(UPLOAD);
  await page.goto(`/${earlier}`);
  await expect(page.getByText('Newly uploaded photos: 2')).toBeVisible();
  await expect(cards(page)).toHaveCount(2);
});

test('an upload that is no longer there is said, and all photos are shown', async ({ page }) => {
  await openArchive(page);
  for (const code of ['zzz-zzz', 'nonsense']) {
    await page.goto(`/?page=photos&edit&uploaded=${code}`);
    await expect(page.getByRole('status').filter({ hasText: 'no longer in the archive' }), code).toBeVisible();
    await expect(showAll(page)).toHaveCount(0);
    await expect.poll(() => query(page)).toBe('');
  }
});
